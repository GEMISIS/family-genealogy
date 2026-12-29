/**
 * What an administrator does to the record directly: people (create, edit, merge, hide, remove),
 * parent links and partnerships (create, change kind or grade, remove), sources and their files,
 * citations on links, the change log with undo, and the "unsourced links" report.
 *
 * Every change here is one transaction: the rows, a change-log entry (who, when, the record before
 * and after) and the bump of the tree version go together or not at all. A removal for good also
 * deletes every stored version of the files involved, and its log entry keeps who, when and why
 * but none of the content; what earlier entries kept of the removed thing is blanked as well.
 *
 * Nothing in this module is reachable by a member or by an MCP tool: the routes that call it are
 * all `adminOnly` (routes/admin.ts).
 */
import { randomBytes } from 'node:crypto';
import { JOURNEY_SOURCE_BASE as SITE_SOURCE_BASE, SOURCE_FILE_SPEC, SOURCE_SPEC } from '../db/importer';
import { loadJourneyRecords, planDeleteJourney, planJourney } from '../db/journey-writer';
import { mergeNarrative } from './narrative';
import { servedNarrative } from '../db/narrative';
import { PART_COLUMNS, PART_ROW_COLUMNS, derivedBirthOf, isPartMark, partIsSet, partMark, planNameParts, storedColumns, storedParts } from '../db/name-parts';
import { comparable, planDeletePerson, planPeople } from '../db/people-writer';
import { marksOf } from '../db/site-fields';
import type { LinkRow, PartnershipRow, SourceRow } from '../db/records';
import { LINK_COLUMNS, PARTNERSHIP_COLUMNS, SOURCE_COLUMNS, partnershipIdOf, sourceIdOf, sourceOf, sourceRow, splitName, yearIn } from '../db/records';
import { Plan, bumpTreeVersion } from '../db/sync';
import type { Actor, TableSpec } from '../db/sync';
import { loadPeopleFull } from '../db/tree-store';
import type { Db, Queryable, Row } from '../db/types';
import { sqlState } from '../db/types';
import type { AuthProvider, BlobStore } from '../ports';
import { auditReason, planCopyNote, writeAudit } from './audit';
import { storyMdRefs } from './story-md';
import { slugOf } from './blocks';
import { FactAdminError, isFactType, planFactUndo } from './fact-admin';
import { copyDelivery } from './copies';
import { noteCopyKept } from './web-copies';
import { unmark } from './joined';
import type { JourneyRecord } from './journeys';
import { JourneyError, journeyContext, validateJourney } from './journeys';
import { validatePatch } from './overlays';
import { PatchError, applyOps } from './patch';
import { iso } from './profile';
import type { NoticeService } from './notices';
import type { RemovalContext } from './removed';
import { scrubLog } from './kept-log';
import { blankedFiles, forgetJourney, forgetPicture, removeEvent, removeField, removePerson } from './removed';
import type { TreeService } from './snapshot';
import { patchContext } from './suggestions';
import type { TokenService } from './tokens';
import type { PatchOp, Person, SessionUser, Source } from './types';
import type { UploadService } from './uploads';
import { UPLOAD_TYPES } from './uploads';
import { asHttpUrl, asText, isId, isPlainObject } from './validate';
import { dropPlace, filesOfPlace, isProvisional, notProvisional } from './waiting';

/** A refusal with the HTTP status and error code the routes pass on. */
export class AdminError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AdminError';
  }
}

const refuse = (status: number, code: string, message: string): never => {
  throw new AdminError(status, code, message);
};
const notFound = (what: string): never => refuse(404, 'not_found', `No such ${what}.`);

export const LINK_KINDS = ['birth', 'adoptive', 'step', 'foster'] as const;
export const LINK_GRADES = ['confirmed', 'probable', 'lead', 'rejected', 'alternative', 'unknown'] as const;
/** What can be hidden or removed for good. */
export const MODERATED = ['person', 'field', 'media', 'event', 'source-file', 'upload', 'suggestion', 'account', 'journey'] as const;
export type Moderated = (typeof MODERATED)[number];

/** Person fields that can be hidden or removed one at a time (API names). */
export const PERSON_FIELDS = ['about', 'born', 'died', 'buried', 'lived', 'aka', 'evidence', 'summary', 'bio', 'timeline', 'wall', 'changes', 'src', 'media', 'photo', 'spouses', 'parents', 'leadParents', 'adoptive', 'steps', 'years', 'rel', 'side', 'group'] as const;

export interface ChangeView {
  id: string;
  at: string;
  by: string | null;
  actor: string;
  table: string;
  rowId: string;
  action: string;
  before: unknown;
  after: unknown;
  suggestionId: string | null;
  reason: string | null;
  undoneAt: string | null;
  undoes: string | null;
  /** Whether `POST /api/admin/changes/{id}/undo` can take it back. */
  canUndo: boolean;
  /** Of a file fetched from the web for a member (`table` 'web-file', `rowId` the host): how it went, that an assistant asked, and `from`, the host that answered where the address led on to another. Of a page they cited, which is to be fetched: 'to-copy' (or 'over-allowance': it is not), and 'assistant' or 'site'. */
  fetch?: { outcome: string; via: string; from?: string };
  /** Of `assistant-admin-changed`: given or taken away; `one`: of one connection (entries from before that were about a whole account), by its name where that was kept. */
  right?: { on: boolean; one: boolean; name: string | null; to?: string; host?: string };
  /** Of `assistant-connected`: an app (what it calls itself, and the host it sends people to) or a personal token that can read as this account from then on. `to`: as in oauth/sent-to.ts. */
  connected?: { token: boolean; name: string | null; to?: string; host?: string };
  /** Of an invitation the site emailed: for whom, and to which address (null once its account was removed for good). */
  invited?: { personId: string; to: string | null };
}

export interface AdminService {
  // people
  getPerson(id: string): Promise<Record<string, unknown> | null>;
  createPerson(admin: SessionUser, body: unknown): Promise<Person>;
  editPerson(admin: SessionUser, id: string, body: unknown): Promise<Person>;
  /** The parts of a person's name as the site reads them (first and middle names, surname, those at birth). */
  personNames(id: string): Promise<EditorNames>;
  /** `{into, reason}` merges; `{into, dryRun: true}` answers what the merge would move and the person it would leave, and changes nothing. */
  mergePeople(admin: SessionUser, fromId: string, body: unknown): Promise<{ into: string; removed: string; moved: Record<string, number>; dryRun?: true; person?: Person }>;
  // journeys
  /** Every journey as it is written, hidden ones included (`hidden`, `origin` beside the record). */
  listJourneys(): Promise<(JourneyRecord & { hidden: boolean; origin: string })[]>;
  getJourney(id: string): Promise<(JourneyRecord & { hidden: boolean; origin: string }) | null>;
  createJourney(admin: SessionUser, body: unknown): Promise<JourneyRecord>;
  editJourney(admin: SessionUser, id: string, body: unknown): Promise<JourneyRecord>;
  /** Merges the journey `fromId` into `{into}`: travellers, sources, pictures, places to visit and chapters are joined, then `fromId` goes. */
  mergeJourneys(admin: SessionUser, fromId: string, body: unknown): Promise<{ into: string; removed: string }>;
  // links
  putLink(admin: SessionUser, body: unknown, existing?: { childId: string; parentId: string }): Promise<Record<string, unknown>>;
  deleteLink(admin: SessionUser, childId: string, parentId: string, body: unknown): Promise<void>;
  putPartnership(admin: SessionUser, body: unknown, id?: string): Promise<Record<string, unknown>>;
  deletePartnership(admin: SessionUser, id: string, body: unknown): Promise<void>;
  /** With `page`, `limit` rows of each list from `offset` (or of the one list named); without, the first 2000 of each. The totals are of all of them. */
  unsourcedLinks(page?: { limit: number; offset: number; list?: 'parentLinks' | 'partnerships' }): Promise<{ parentLinks: Record<string, unknown>[]; partnerships: Record<string, unknown>[]; totals: { parentLinks: number; unsourcedParentLinks: number; partnerships: number; unsourcedPartnerships: number } }>;
  // sources, files, citations
  putSource(admin: SessionUser, body: unknown, n?: number): Promise<Source>;
  addSourceFile(admin: SessionUser, n: number, body: unknown): Promise<Record<string, unknown>>;
  reorderSourceFile(admin: SessionUser, fileId: string, body: unknown): Promise<void>;
  /** `{order: [fileId, …]}`: the scans of one source become pages 1, 2, 3… in that order, at once. Returns how many moved. */
  reorderSourceFiles(admin: SessionUser, n: number, body: unknown): Promise<number>;
  addCitation(admin: SessionUser, body: unknown): Promise<Record<string, unknown>>;
  deleteCitation(admin: SessionUser, id: string, body?: unknown): Promise<void>;
  // hide, unhide, remove for good
  /** `via`: an account disabled or enabled through an administrator's assistant is marked so in the audit trail. */
  hide(admin: SessionUser, body: unknown, hidden: boolean, opts?: { via?: 'assistant' }): Promise<{ kind: Moderated; id: string; hidden: boolean }>;
  remove(admin: SessionUser, body: unknown): Promise<{ kind: Moderated; id: string; versions: number; detail: Record<string, number | boolean | string> }>;
  hidden(): Promise<Record<string, unknown>>;
  // change log
  changes(opts: { table?: string; rowId?: string; before?: string; limit?: number }): Promise<ChangeView[]>;
  undo(admin: SessionUser, changeId: string, body: unknown): Promise<{ undone: string; table: string; rowId: string }>;
}

export interface AdminDeps {
  db: Db;
  tree: TreeService;
  auth: AuthProvider;
  tokens: TokenService;
  /** Refuses the ID tokens an account has out, on every warm function at once (core/session.ts `endIdTokens`). */
  endSessions(sub: string): Promise<void>;
  /** An account is gone: a browser that began a registration at its address has nothing to finish. */
  registrationGone?(email: string): Promise<void>;
  /** A request or a contribution is there no more: the notice that announced it goes (core/setup.ts `resolved`). */
  settled?(refId: string): Promise<void>;
  uploads: UploadService;
  /** Removes a file sent with a suggestion for good, as its own route does (core/suggestions.ts). */
  removeAttachment: (admin: SessionUser, uploadId: string, body: unknown) => Promise<{ versions: number }>;
  /** The data bucket (pictures, uploads) and the archive bucket (saved copies, scans). */
  blobs: BlobStore;
  archive?: BlobStore;
  now: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  forgetUser(sub: string): void;
  /** Tells an account holder when their account was disabled, enabled again or removed. */
  notices?: NoticeService;
}

export interface EditorNames {
  /** The first name alone. */
  given: string;
  middle: string;
  surname: string;
  birthMiddle: string;
  birthSurname: string;
}

/** The names the administrator's editor shows: the parts as the site reads them (db/name-parts.ts). */
async function editorNames(q: Queryable, id: string, row: Row): Promise<EditorNames> {
  const parts = storedParts(row, await derivedBirthOf(q, id, row));
  return { given: parts.given ?? '', middle: parts.middle ?? '', surname: parts.surname ?? '', birthMiddle: parts.birthMiddle ?? '', birthSurname: typeof row.birth_surname === 'string' ? row.birth_surname : '' };
}

/** An account removed for good takes its address with it: off the invitation it came with, and out of what the log says of that. */
async function forgetAddress(q: Queryable, sub: string, at: string): Promise<void> {
  for (const { id, email } of await q.query<{ id: string; email?: string | null }>('SELECT * FROM fh.invite WHERE used_by = $1', [sub])) {
    if (!email) continue;
    await q.execute('UPDATE fh.invite SET email = NULL, updated_at = $2 WHERE id = $1', [id, at]);
    for (const e of await q.query<Row>("SELECT id, detail FROM fh.change_log WHERE table_name = 'invite' AND row_id = $1", [id])) {
      if (!isPlainObject(e.detail) || !('to' in e.detail)) continue;
      const { to: _to, ...rest } = e.detail;
      await q.execute('UPDATE fh.change_log SET detail = $2, updated_at = $3 WHERE id = $1', [e.id, rest, at]);
    }
  }
}

/** Where a connected app sends people, as the audit entry kept it: the host alone. */
const sendsTo = (d: Record<string, unknown>): { to?: string; host?: string } => ({ ...(typeof d.to === 'string' ? { to: d.to } : {}), ...(typeof d.host === 'string' ? { host: d.host } : {}) });
const UNDOABLE = new Set(['person', 'source', 'parent_link', 'partnership', 'journey', 'person-profile', 'person-names']);
const CITATION_ROW_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'person_id', 'event_id', 'partnership_id', 'child_id', 'parent_id', 'note', 'position'] };

function slug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function createAdminService(deps: AdminDeps): AdminService {
  const { db, tree, now } = deps;
  const actorOf = (admin: SessionUser): Actor => ({ accountId: admin.sub, kind: 'account', label: admin.sub });
  const text = (v: unknown, max: number, what: string, multiline = false): string | null => {
    if (v === undefined || v === null || v === '') return null;
    const t = asText(v, { max, multiline });
    return t === null ? refuse(400, 'invalid_input', `${what} must be text of at most ${max} characters.`) : t;
  };
  const oneOf = <T extends string>(v: unknown, list: readonly T[], what: string): T => ((list as readonly unknown[]).includes(v) ? (v as T) : refuse(400, 'invalid_input', `${what} must be one of ${list.join(', ')}.`));
  const personExists = async (q: Queryable, id: unknown): Promise<string> => {
    if (!isId(id) || !(await q.query('SELECT 1 FROM fh.person WHERE id = $1', [id])).length) return refuse(400, 'invalid_person', 'That person is not in the record.');
    return id;
  };
  /** Runs a write and turns the database's own refusals into answers. */
  const write = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      const out = await fn();
      tree.invalidate();
      return out;
    } catch (e) {
      if (e instanceof PatchError) return refuse(409, 'conflict', e.message);
      if (sqlState(e) === '23503') return refuse(409, 'conflict', 'Something this refers to is not in the record (or something else still refers to it).');
      if (sqlState(e) === '23505') return refuse(409, 'conflict', 'That already exists.');
      throw e;
    }
  };

  /** Applies patch operations as an administrator's own change, in one transaction. */
  async function applyPatch(admin: SessionUser, ops: PatchOp[], reason: string | null): Promise<Person[]> {
    const nowMs = now();
    return write(() =>
      db.tx(async (q) => {
        const ids = ops.flatMap((op) => (op.op === 'addPerson' ? [] : op.op === 'addSource' ? op.personIds : [op.personId]));
        const { people } = await loadPeopleFull(q, [...new Set(ids)]);
        const next = Math.max(SITE_SOURCE_BASE, Number((await q.query<{ n: number | string | null }>('SELECT max(number) AS n FROM fh.source'))[0]?.n ?? 0)) + 1;
        const result = applyOps(ops, people, next);
        const plan = new Plan();
        for (const s of result.sources) {
          plan.insert(SOURCE_SPEC, sourceRow(s, () => false), { position: s.n });
          plan.log({ table: 'source', rowId: sourceIdOf(s.n), action: 'create', before: null, after: s, reason });
        }
        await planPeople(q, plan, result.people, { reason, siteEdit: { by: admin.sub, at: new Date(nowMs).toISOString() } });
        await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        return result.people;
      }),
    );
  }

  const linkView = (l: LinkRow): Record<string, unknown> => ({ childId: l.child_id, parentId: l.parent_id, kind: l.kind, grade: l.grade, possible: l.is_possible, evidence: l.evidence ?? '', stepTiming: l.step_timing, via: l.via_parent_id });
  const partnershipView = (s: PartnershipRow): Record<string, unknown> => ({ id: s.id, a: s.person_a_id, b: s.person_b_id, kind: s.kind, startDate: s.start_date ?? '', startYear: s.start_year, startPlace: s.start_place ?? '', endDate: s.end_date ?? '', endReason: s.end_reason ?? '', grade: s.grade, evidence: s.evidence ?? '' });

  /** Deletes an object for good unless another row still uses the same key. Returns versions deleted. */
  async function removeObject(store: BlobStore | undefined, key: string | null, stillUsed: boolean): Promise<number> {
    if (!key || stillUsed) return 0;
    if (!store) return refuse(503, 'unavailable', 'The file store is not available, so nothing was removed.');
    return store.remove(key);
  }

  /** Reads a journey from a request body, strictly: everything it points at must be in the record. */
  const checkedJourney = async (input: unknown) => {
    try {
      return validateJourney(input, journeyContext(await tree.get()));
    } catch (e) {
      if (e instanceof JourneyError) return refuse(400, 'invalid_journey', e.message);
      throw e;
    }
  };

  return {
    async listJourneys() {
      return [...(await loadJourneyRecords(db)).values()].map((j) => ({ ...j.record, hidden: j.hidden, origin: j.origin }));
    },

    async getJourney(id) {
      const j = isId(id) ? (await loadJourneyRecords(db, [id])).get(id) : undefined;
      return j ? { ...j.record, hidden: j.hidden, origin: j.origin } : null;
    },

    async createJourney(admin, body) {
      if (!isPlainObject(body) || !isPlainObject(body.journey)) return refuse(400, 'invalid_input', 'Send the new journey as {journey: {title, from, to, …}}.');
      const { record, hints } = await checkedJourney(body.journey);
      if (record.id) {
        if ((await db.query('SELECT 1 FROM fh.journey WHERE id = $1', [record.id])).length) return refuse(409, 'conflict', 'A journey with that id exists already.');
      } else {
        // the id is part of every link to the journey, so it is made once, readable and unique
        const base = slugOf(record.title).slice(0, 70) || 'journey';
        let id = base;
        while (id === 'arcs' || id.length < 2 || (await db.query('SELECT 1 FROM fh.journey WHERE id = $1', [id])).length) id = `${base}-${randomBytes(2).toString('hex')}`;
        record.id = id;
      }
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const plan = new Plan();
          await planJourney(q, plan, record, { hints, origin: 'site', contributedBy: admin.sub, reason: auditReason(body) ?? null, before: null });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
      deps.log?.('admin_journey_created', { id: record.id, by: admin.sub });
      return record;
    },

    async editJourney(admin, id, body) {
      if (!isPlainObject(body) || !isPlainObject(body.journey)) return refuse(400, 'invalid_input', 'Send what changes as {journey: {…}}: the fields given replace what is there.');
      const stored = isId(id) ? (await loadJourneyRecords(db, [id])).get(id) : undefined;
      if (!stored) return notFound('journey');
      // the fields given replace the stored ones; a list is replaced whole
      const { record, hints } = await checkedJourney({ ...stored.record, ...body.journey, id });
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const current = (await loadJourneyRecords(q, [id])).get(id);
          if (!current) return notFound('journey');
          const plan = new Plan();
          await planJourney(q, plan, record, { hints, reason: auditReason(body) ?? null, before: current });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
      deps.log?.('admin_journey_edited', { id, by: admin.sub });
      return record;
    },

    async mergeJourneys(admin, fromId, body) {
      const into = isPlainObject(body) && isId(body.into) ? body.into : refuse(400, 'invalid_input', 'Say which journey to merge into: {into}.');
      if (!isId(fromId) || into === fromId) return refuse(400, 'invalid_input', 'Two different journeys are needed.');
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const both = await loadJourneyRecords(q, [into, fromId]);
          const kept = both.get(into);
          const gone = both.get(fromId);
          if (!kept || !gone) return notFound('journey');
          const a = kept.record;
          const b = gone.record;
          // the kept journey takes what it lacked; lists are joined, its own entries first
          const merged: JourneyRecord = { ...a };
          for (const k of ['from', 'to', 'depart', 'arrive', 'vessel', 'route', 'summary', 'evidence', 'event'] as const) if (!a[k] && b[k]) merged[k] = b[k];
          if (a.means === 'unknown') merged.means = b.means;
          if (a.kind === 'other') merged.kind = b.kind;
          if (a.grade === 'unknown') merged.grade = b.grade;
          merged.people = [...a.people, ...b.people.filter((p) => !a.people.some((x) => x.id === p.id))];
          merged.stops = a.stops.length ? a.stops : b.stops;
          merged.src = [...new Set([...a.src, ...b.src])];
          merged.media = [...new Set([...a.media, ...b.media])];
          merged.places_to_visit = [...new Set([...a.places_to_visit, ...b.places_to_visit])];
          merged.stories = [...new Set([...a.stories, ...b.stories])];
          const plan = new Plan();
          await planJourney(q, plan, merged, { action: 'merge', reason: auditReason(body) ?? null, before: kept, detail: { merged: fromId } });
          planDeleteJourney(plan, fromId);
          plan.log({ table: 'journey', rowId: fromId, action: 'merge', before: b, after: null, reason: auditReason(body) ?? null, detail: { into } });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
      deps.log?.('admin_journey_merged', { into, by: admin.sub });
      return { into, removed: fromId };
    },

    async getPerson(id) {
      if (!isId(id)) return null;
      const { people, rows } = await loadPeopleFull(db, [id]);
      const person = people.get(id);
      const row = rows.personRows[0];
      if (!person || !row) return null;
      const childLinks = await db.query<LinkRow>(`SELECT ${LINK_COLUMNS.join(', ')} FROM fh.parent_link WHERE parent_id = $1`, [id]);
      const hiddenFields = (await db.query<{ field: string }>('SELECT field FROM fh.hidden_field WHERE person_id = $1 ORDER BY field', [id])).map((r) => r.field);
      const account = (await db.query<Row>('SELECT id, email, role, status FROM fh.account WHERE person_id = $1', [id]))[0] ?? null;
      const cites = await db.query<Row>('SELECT id, source_id, child_id, parent_id, partnership_id, note FROM fh.citation WHERE child_id = $1 OR parent_id = $1 OR partnership_id IN (SELECT id FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1)', [id]);
      return {
        person,
        names: await editorNames(db, id, row),
        hidden: row.hidden_at !== null,
        hiddenFields,
        parentLinks: rows.links.map(linkView),
        childLinks: childLinks.map(linkView),
        partnerships: rows.partnerships.map(partnershipView),
        linkCitations: cites.map((c) => ({ id: c.id, source: Number(String(c.source_id).slice(1)), childId: c.child_id, parentId: c.parent_id, partnershipId: c.partnership_id, note: c.note ?? '' })),
        // every picture this person is in, the hidden ones included
        media: (await db.query<Row>('SELECT m.id, m.caption, m.kind, m.origin, m.hidden_at FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE mp.person_id = $1 ORDER BY mp.person_position, m.id', [id])).map((m) => ({ id: m.id, caption: m.caption ?? '', kind: m.kind ?? '', origin: m.origin ?? '', hidden: m.hidden_at !== null })),
        account: account ? { sub: account.id, email: account.email, role: account.role, status: account.status } : null,
      };
    },

    async createPerson(admin, body) {
      if (!isPlainObject(body) || !isPlainObject(body.person)) return refuse(400, 'invalid_input', 'Send the new person as {person: {name, …}}.');
      const input = { ...body.person };
      if (input.id === undefined || input.id === null || input.id === '') {
        const base = slug(String(input.name ?? '')) || 'person';
        const snap = await tree.get();
        let id = base;
        // the id is part of every link to this person, so it is made once, readable and unique
        while (snap.index.pos.has(id) || (await db.query('SELECT 1 FROM fh.person WHERE id = $1', [id])).length) id = `${base}-${randomBytes(2).toString('hex')}`;
        input.id = id;
      }
      // somebody with a name and nothing said of how sure it is: on a person's word, as on a page (never "name not yet found")
      if (input.status === undefined || input.status === null || input.status === '') input.status = 'probable';
      const check = validatePatch({ op: 'addPerson', person: input }, patchContext(await tree.get()));
      if (!check.ok) return refuse(400, 'invalid_input', check.message);
      const [person] = await applyPatch(admin, check.ops, auditReason(body) ?? null);
      deps.log?.('admin_person_created', { id: person.id, by: admin.sub });
      return person;
    },

    async editPerson(admin, id, body) {
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send {fields: {…}} and/or {names: {…}}.');
      if (!isId(id) || !(await db.query('SELECT 1 FROM fh.person WHERE id = $1', [id])).length) return notFound('person');
      let person: Person | undefined;
      if (body.fields !== undefined) {
        // the same gate a suggestion's patch goes through: unknown fields refused, text cleaned, ids checked
        const check = validatePatch({ op: 'set', personId: id, fields: body.fields }, patchContext(await tree.get()));
        if (!check.ok) return refuse(400, 'invalid_input', check.message);
        [person] = await applyPatch(admin, check.ops, auditReason(body) ?? null);
      }
      if (body.names !== undefined) {
        if (!isPlainObject(body.names)) return refuse(400, 'invalid_input', 'names must be an object.');
        const set: Partial<Record<'given' | 'middle' | 'surname' | 'birthMiddle', string | null>> = {};
        if ('given' in body.names) set.given = text(body.names.given, 200, 'First name') || null;
        if ('middle' in body.names) set.middle = text(body.names.middle, 200, 'Middle names') || null;
        if ('birthMiddle' in body.names) set.birthMiddle = text(body.names.birthMiddle, 200, 'Middle names at birth') || null;
        if ('surname' in body.names) set.surname = text(body.names.surname, 200, 'Surname') || null;
        const birth = 'birthSurname' in body.names ? text(body.names.birthSurname, 200, 'Birth surname') || null : undefined;
        if (Object.keys(set).length || birth !== undefined) {
          const nowMs = now();
          await write(() =>
            db.tx(async (q) => {
              const plan = new Plan();
              if (birth !== undefined) {
                const before = (await q.query<Row>('SELECT birth_surname FROM fh.person WHERE id = $1', [id]))[0];
                plan.statement('UPDATE fh.person SET birth_surname = $2, updated_at = $3, updated_by = $4 WHERE id = $1', [id, birth, new Date(nowMs).toISOString(), admin.sub], 1);
                plan.log({ table: 'person-profile', rowId: id, action: 'update', before, after: { birth_surname: birth } });
              }
              // the parts typed here are marked, so the import keeps them; the others are read again (db/name-parts.ts)
              await planNameParts(q, plan, id, { set, ...(birth !== undefined ? { birthSurname: birth } : {}) }, { by: admin.sub, at: new Date(nowMs).toISOString() });
              await plan.applyIn(q, { actor: actorOf(admin), nowMs });
            }),
          );
        }
      }
      deps.log?.('admin_person_edited', { id, by: admin.sub });
      return person ?? ((await loadPeopleFull(db, [id])).people.get(id) as Person);
    },

    async personNames(id) {
      const row = (await db.query<Row>(`SELECT ${PART_ROW_COLUMNS} FROM fh.person WHERE id = $1`, [id]))[0];
      return row ? editorNames(db, id, row) : { given: '', middle: '', surname: '', birthMiddle: '', birthSurname: '' };
    },

    async mergePeople(admin, fromId, body) {
      const into = isPlainObject(body) ? body.into : undefined;
      const reason = auditReason(body);
      if (!isId(fromId) || !isId(into) || into === fromId) return refuse(400, 'invalid_input', 'Say which person to merge into: {into: "<person id>", reason}.');
      // {dryRun: true}: everything is worked out in a transaction that is then undone, so the answer is exact and nothing changes
      const dryRun = isPlainObject(body) && body.dryRun === true;
      if (!reason && !dryRun) return refuse(400, 'reason_required', 'Say why these two rows are the same person.');
      const nowMs = now();
      const at = new Date(nowMs).toISOString();
      class Preview extends Error {
        constructor(
          readonly moved: Record<string, number>,
          readonly person: Person,
        ) {
          super('dry run');
        }
      }
      let joined: string[] = [];
      const run = () =>
        db.tx(async (q) => {
          joined = [];
          const { people } = await loadPeopleFull(q, [fromId, into]);
          const from = people.get(fromId);
          const target = people.get(into);
          if (!from || !target) return notFound('person');
          const accounts = await q.query<{ id: string; person_id: string }>('SELECT id, person_id FROM fh.account WHERE person_id IN ($1, $2)', [fromId, into]);
          if (accounts.length > 1) return refuse(409, 'both_have_accounts', 'Both rows have an account. Remove or re-link one account first.');
          const n: Record<string, number> = {};
          const run = async (name: string, sql: string, params: unknown[] = [fromId, into]) => {
            n[name] = (n[name] ?? 0) + (await q.execute(sql, params));
          };
          const linkCols = 'kind, grade, evidence, is_possible, step_timing, via_parent_id, position, step_position, origin';
          // --- parent links: as a child, then as a parent. New rows first, citations follow, old rows last.
          await run('parentLinks', `INSERT INTO fh.parent_link (child_id, parent_id, ${linkCols}, created_at, updated_at, updated_by)
             SELECT $2, l.parent_id, ${linkCols.split(', ').map((c) => `l.${c}`).join(', ')}, $3, $3, $4 FROM fh.parent_link l
              WHERE l.child_id = $1 AND l.parent_id <> $2 AND NOT EXISTS (SELECT 1 FROM fh.parent_link x WHERE x.child_id = $2 AND x.parent_id = l.parent_id)`, [fromId, into, at, admin.sub]);
          await run('parentLinks', `INSERT INTO fh.parent_link (child_id, parent_id, ${linkCols}, created_at, updated_at, updated_by)
             SELECT l.child_id, $2, ${linkCols.split(', ').map((c) => `l.${c}`).join(', ')}, $3, $3, $4 FROM fh.parent_link l
              WHERE l.parent_id = $1 AND l.child_id <> $2 AND NOT EXISTS (SELECT 1 FROM fh.parent_link x WHERE x.parent_id = $2 AND x.child_id = l.child_id)`, [fromId, into, at, admin.sub]);
          await run('citations', 'UPDATE fh.citation SET child_id = $2 WHERE child_id = $1 AND parent_id <> $2');
          await run('citations', 'UPDATE fh.citation SET parent_id = $2 WHERE parent_id = $1 AND child_id <> $2');
          await q.execute('DELETE FROM fh.citation WHERE child_id = $1 OR parent_id = $1', [fromId]);
          await q.execute('DELETE FROM fh.parent_link WHERE child_id = $1 OR parent_id = $1', [fromId]);
          await q.execute('UPDATE fh.parent_link SET via_parent_id = $2 WHERE via_parent_id = $1', [fromId, into]);
          // --- partnerships: re-made under the kept person, unless that couple is on record already
          const partnerships = await q.query<PartnershipRow>('SELECT * FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', [fromId]);
          for (const s of partnerships) {
            const other = s.person_a_id === fromId ? s.person_b_id : s.person_a_id;
            const newId = partnershipIdOf(into, other);
            if (other !== into && !(await q.query('SELECT 1 FROM fh.partnership WHERE id = $1', [newId])).length) {
              const mineIsA = s.person_a_id === fromId;
              const intoIsA = into < other;
              const [textMine, textOther, posMine, posOther] = mineIsA ? [s.text_a, s.text_b, s.position_a, s.position_b] : [s.text_b, s.text_a, s.position_b, s.position_a];
              await q.execute(
                `INSERT INTO fh.partnership (id, person_a_id, person_b_id, kind, start_date, start_year, start_place, end_date, end_reason, grade, evidence, text_a, text_b, position_a, position_b, created_at, updated_at, updated_by, origin, end_place)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16, $17, 'site', $18)`,
                [newId, intoIsA ? into : other, intoIsA ? other : into, s.kind, s.start_date, s.start_year, s.start_place, s.end_date, s.end_reason, s.grade, s.evidence, intoIsA ? textMine : textOther, intoIsA ? textOther : textMine, intoIsA ? posMine + 100 : posOther, intoIsA ? posOther : posMine + 100, at, admin.sub, s.end_place ?? null],
              );
              n.partnerships = (n.partnerships ?? 0) + 1;
            }
            if (other !== into) await q.execute('UPDATE fh.citation SET partnership_id = $2 WHERE partnership_id = $1', [s.id, newId]);
            else await q.execute('DELETE FROM fh.citation WHERE partnership_id = $1', [s.id]);
            await q.execute('DELETE FROM fh.partnership WHERE id = $1', [s.id]);
          }
          // --- everything that simply points at the person
          await run('events', 'UPDATE fh.event SET person_id = $2, position = position + 1000 WHERE person_id = $1');
          // what members sent about themselves, with how it was decided. What waits joins what waits there of the same account: an administrator decides it once
          const sent = await q.query<Row>('SELECT id, account_id, status FROM fh.contribution WHERE person_id = $1 ORDER BY created_at, id', [fromId]);
          for (const c of sent) {
            const waits = c.status === 'pending' ? (await q.query<Row>("SELECT id FROM fh.contribution WHERE account_id = $1 AND person_id = $2 AND status = 'pending' ORDER BY created_at LIMIT 1", [c.account_id, into]))[0] : undefined;
            if (!waits) {
              await q.execute('UPDATE fh.contribution SET person_id = $2, updated_at = $3 WHERE id = $1', [c.id, into, at]);
              continue;
            }
            for (const table of ['event', 'media']) await q.execute(`UPDATE fh.${table} SET contribution_id = $2, updated_at = $3 WHERE contribution_id = $1`, [c.id, waits.id, at]);
            await q.execute('UPDATE fh.contribution SET updated_at = $2 WHERE id = $1', [waits.id, at]);
            await q.execute('DELETE FROM fh.contribution WHERE id = $1', [c.id]);
            joined.push(String(c.id));
          }
          if (sent.length) n.contributions = sent.length;
          await q.execute('DELETE FROM fh.citation WHERE person_id = $1 AND source_id IN (SELECT source_id FROM fh.citation WHERE person_id = $2)', [fromId, into]);
          await run('citations', 'UPDATE fh.citation SET person_id = $2, position = position + 1000 WHERE person_id = $1');
          await q.execute('DELETE FROM fh.media_person WHERE person_id = $1 AND media_id IN (SELECT media_id FROM fh.media_person WHERE person_id = $2)', [fromId, into]);
          await run('pictures', 'UPDATE fh.media_person SET person_id = $2, person_position = person_position + 1000 WHERE person_id = $1');
          await q.execute('DELETE FROM fh.story_person WHERE person_id = $1 AND story_slug IN (SELECT story_slug FROM fh.story_person WHERE person_id = $2)', [fromId, into]);
          await run('chapters', 'UPDATE fh.story_person SET person_id = $2 WHERE person_id = $1');
          await run('service', 'UPDATE fh.service_record SET person_id = $2 WHERE person_id = $1');
          await q.execute('UPDATE fh.service_record SET via_person_id = $2 WHERE via_person_id = $1', [fromId, into]);
          await q.execute('DELETE FROM fh.place_to_visit_person WHERE person_id = $1 AND place_to_visit_id IN (SELECT place_to_visit_id FROM fh.place_to_visit_person WHERE person_id = $2)', [fromId, into]);
          await run('placesToVisit', 'UPDATE fh.place_to_visit_person SET person_id = $2 WHERE person_id = $1');
          await q.execute('DELETE FROM fh.journey_person WHERE person_id = $1 AND journey_id IN (SELECT journey_id FROM fh.journey_person WHERE person_id = $2)', [fromId, into]);
          await run('journeys', 'UPDATE fh.journey_person SET person_id = $2 WHERE person_id = $1');
          await q.execute('UPDATE fh.account SET start_person_id = $2 WHERE start_person_id = $1', [fromId, into]);
          await q.execute('DELETE FROM fh.hidden_field WHERE person_id = $1', [fromId]);
          await run('invites', 'UPDATE fh.invite SET person_id = $2 WHERE person_id = $1');
          await run('accounts', 'UPDATE fh.account SET person_id = $2 WHERE person_id = $1');
          await q.execute('UPDATE fh.person SET relation_via_id = $2 WHERE relation_via_id = $1', [fromId, into]);
          await run('suggestions', 'UPDATE fh.suggestion SET person_id = $2 WHERE person_id = $1');
          // --- the kept row takes what it lacked; the other name is remembered as "also known as"
          const fill = ['given_names', 'surname', 'birth_surname', 'birth_date', 'birth_year', 'birth_place', 'birth_place_id', 'birth_country', 'birth_region', 'birth_place_then', 'birth_place_quality', 'death_date', 'death_year', 'death_place', 'death_place_id', 'burial_place', 'memorial_url', 'burial_place_id', 'lived', 'evidence', 'summary', 'biography', 'research_note', 'change_note', 'branch_id', 'side'];
          const [a, b] = [(await q.query<Row>('SELECT * FROM fh.person WHERE id = $1', [into]))[0], (await q.query<Row>('SELECT * FROM fh.person WHERE id = $1', [fromId]))[0]];
          const values: Row = {};
          for (const c of fill) if ((a[c] === null || a[c] === '') && b[c] !== null && b[c] !== '') values[c] = b[c];
          // the story is one document: the other row's whole when this one has none, else what it lacked joins it
          if ('summary' in values || 'biography' in values) {
            const bare = !a.summary && !a.biography && !a.narrative;
            values.narrative = bare ? (b.narrative ?? null) : mergeNarrative(servedNarrative(a.narrative, a.summary, a.biography), (values.summary ?? a.summary) as string | null, (values.biography ?? a.biography) as string[] | null) || null;
          }
          // the other row's name and its other names join the kept person's names
          const kept = await q.query<Row>('SELECT full_text, position FROM fh.person_name WHERE person_id = $1', [into]);
          const theirs = await q.query<Row>('SELECT full_text FROM fh.person_name WHERE person_id = $1 ORDER BY position', [fromId]);
          await q.execute('DELETE FROM fh.person_name WHERE person_id = $1', [fromId]);
          const known = new Set(kept.map((n) => String(n.full_text)));
          let next = kept.reduce((m, n) => Math.max(m, Number(n.position)), -1) + 1;
          for (const x of [b.display_name as string, ...theirs.map((n) => String(n.full_text))]) {
            if (!x || x === a.display_name || known.has(x)) continue;
            known.add(x);
            const parts = splitName(x);
            await q.execute("INSERT INTO fh.person_name (id, person_id, kind, given, surname, full_text, position, origin, created_at, updated_at) VALUES ($1, $2, 'alias', $3, $4, $5, $6, 'record', $7, $7)", [`${into}:m${next}-${randomBytes(2).toString('hex')}`, into, parts.given, parts.surname, x, next, at]);
            next++;
          }
          // middle names at birth set on the other row are kept with their mark, without which the column says nothing
          if (partIsSet(b, 'birthMiddle') && !partIsSet(a, 'birthMiddle')) {
            values.birth_middle_names = b.birth_middle_names ?? null;
            values.site_fields = { ...marksOf(a.site_fields), [partMark('birthMiddle')]: marksOf(b.site_fields)[partMark('birthMiddle')] };
          }
          values.updated_at = at;
          values.updated_by = admin.sub;
          const cols = Object.keys(values);
          await q.execute(`UPDATE fh.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [into, ...cols.map((c) => values[c])]);
          await q.execute('DELETE FROM fh.person WHERE id = $1', [fromId]);
          // (the kept one is not the work of somebody who added themselves alone)
          await unmark(q, [fromId, into]);
          const merged = (await loadPeopleFull(q, [into])).people.get(into) as Person;
          const plan = new Plan();
          if (dryRun) throw new Preview(n, merged);
          plan.log({ table: 'person', rowId: into, action: 'merge', before: { kept: comparable(target), merged: comparable(from) }, after: comparable(merged), reason, detail: { from: fromId } });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
          return n;
        });
      if (dryRun) {
        try {
          await run();
        } catch (e) {
          if (e instanceof Preview) return { into, removed: fromId, moved: e.moved, dryRun: true, person: e.person };
          if (e instanceof AdminError) throw e;
          if (sqlState(e) === '23503' || sqlState(e) === '23505') return refuse(409, 'conflict', 'These two rows cannot be merged as they stand.');
          throw e;
        }
      }
      const moved = await write(run);
      for (const id of joined) await deps.settled?.(id);
      deps.log?.('admin_people_merged', { into, by: admin.sub });
      return { into, removed: fromId, moved };
    },

    async putLink(admin, body, existing) {
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the link as JSON.');
      const nowMs = now();
      // read before the transaction opens: the tree is loaded in a transaction of its own
      const lineage = patchContext(await tree.get());
      return write(() =>
        db.tx(async (q) => {
          const childId = existing?.childId ?? (await personExists(q, body.childId));
          const parentId = existing?.parentId ?? (await personExists(q, body.parentId));
          if (childId === parentId) return refuse(400, 'invalid_input', 'Nobody is their own parent.');
          const old = (await q.query<LinkRow>(`SELECT ${LINK_COLUMNS.join(', ')} FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2`, [childId, parentId]))[0];
          if (existing && !old) return notFound('link');
          if (!existing && old) return refuse(409, 'conflict', 'These two are already linked. Change that link instead.');
          const next: LinkRow = old ? { ...old } : { child_id: childId, parent_id: parentId, kind: 'birth', grade: 'probable', evidence: null, is_possible: false, step_timing: null, via_parent_id: null, position: 0, step_position: null };
          if (body.kind !== undefined) next.kind = oneOf(body.kind, LINK_KINDS, 'kind');
          if (body.grade !== undefined) next.grade = oneOf(body.grade, LINK_GRADES, 'grade');
          if (body.possible !== undefined) next.is_possible = body.possible === true;
          if (body.evidence !== undefined) next.evidence = text(body.evidence, 4000, 'The evidence', true);
          if (next.kind === 'step' && next.step_position === null) {
            next.step_position = 0;
            next.step_timing = 'unknown';
          }
          if (next.kind !== 'step' && old?.kind === 'step') {
            next.step_position = null;
            next.step_timing = null;
          }
          if (!old) {
            // a descendant cannot become a parent
            if (lineage.isDescendant?.(childId, parentId)) return refuse(400, 'invalid_input', 'That would make a descendant the parent of their own ancestor.');
            next.position = Number((await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.parent_link WHERE child_id = $1', [childId]))[0].n);
          }
          const plan = new Plan();
          const spec = { table: 'fh.parent_link', key: ['child_id', 'parent_id'], columns: LINK_COLUMNS };
          // made or changed on the site: the import leaves it alone from now on
          if (old) plan.update(spec, next, { origin: 'site' });
          else plan.insert(spec, next, { origin: 'site' });
          plan.log({ table: 'parent_link', rowId: `${childId}|${parentId}`, action: old ? 'update' : 'create', before: old ?? null, after: next, reason: auditReason(body) ?? null });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
          return linkView(next);
        }),
      );
    },

    async deleteLink(admin, childId, parentId, body) {
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const old = (await q.query<LinkRow>(`SELECT ${LINK_COLUMNS.join(', ')} FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2`, [childId, parentId]))[0];
          if (!old) return notFound('link');
          const plan = new Plan();
          // its citations go with it and are kept with the entry, so that taking the removal back restores them
          const citations = await q.query<Row>('SELECT id, source_id, person_id, event_id, partnership_id, child_id, parent_id, note, position FROM fh.citation WHERE child_id = $1 AND parent_id = $2 ORDER BY position', [childId, parentId]);
          plan.statement('DELETE FROM fh.citation WHERE child_id = $1 AND parent_id = $2', [childId, parentId], 2);
          plan.statement('DELETE FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2', [childId, parentId], 1);
          plan.log({ table: 'parent_link', rowId: `${childId}|${parentId}`, action: 'delete', before: old, after: null, reason: auditReason(body) ?? null, detail: { citations } });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
    },

    async putPartnership(admin, body, id) {
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the partnership as JSON.');
      const nowMs = now();
      return write(() =>
        db.tx(async (q) => {
          let old: PartnershipRow | undefined;
          if (id !== undefined) {
            old = (await q.query<PartnershipRow>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')} FROM fh.partnership WHERE id = $1`, [id]))[0];
            if (!old) return notFound('partnership');
          } else {
            const a = await personExists(q, body.a);
            const b = await personExists(q, body.b);
            if (a === b) return refuse(400, 'invalid_input', 'A partnership is between two people.');
            const newId = partnershipIdOf(a, b);
            if ((await q.query('SELECT 1 FROM fh.partnership WHERE id = $1', [newId])).length) return refuse(409, 'conflict', 'These two are already recorded as partners. Change that partnership instead.');
            const count = async (p: string) => Number((await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', [p]))[0].n);
            const [first, second] = a < b ? [a, b] : [b, a];
            old = undefined;
            const fresh: PartnershipRow = { id: newId, person_a_id: first, person_b_id: second, kind: 'marriage', start_date: null, start_year: null, start_place: null, end_date: null, end_reason: null, end_place: null, grade: 'probable', evidence: null, text_a: null, text_b: null, position_a: await count(first), position_b: await count(second) };
            return save(q, undefined, fresh);
          }
          return save(q, old, { ...old });
        }),
      );
      async function save(q: Queryable, old: PartnershipRow | undefined, next: PartnershipRow): Promise<Record<string, unknown>> {
        const b = body as Record<string, unknown>;
        if (b.kind !== undefined) next.kind = text(b.kind, 40, 'kind') ?? 'marriage';
        if (b.grade !== undefined) next.grade = oneOf(b.grade, LINK_GRADES, 'grade');
        if (b.startDate !== undefined) {
          next.start_date = text(b.startDate, 120, 'The start date');
          next.start_year = yearIn(next.start_date);
        }
        if (b.startPlace !== undefined) next.start_place = text(b.startPlace, 200, 'The place');
        if (b.endDate !== undefined) next.end_date = text(b.endDate, 120, 'The end date');
        if (b.endReason !== undefined) next.end_reason = text(b.endReason, 60, 'How it ended');
        if (b.evidence !== undefined) next.evidence = text(b.evidence, 4000, 'The evidence', true);
        const plan = new Plan();
        const spec = { table: 'fh.partnership', key: ['id'], columns: PARTNERSHIP_COLUMNS };
        // made or changed on the site: the import leaves it alone from now on
        if (old) plan.update(spec, next, { origin: 'site' });
        else plan.insert(spec, next, { origin: 'site' });
        plan.log({ table: 'partnership', rowId: next.id, action: old ? 'update' : 'create', before: old ?? null, after: next, reason: auditReason(body) ?? null });
        await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        return partnershipView(next);
      }
    },

    async deletePartnership(admin, id, body) {
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const old = (await q.query<PartnershipRow>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')} FROM fh.partnership WHERE id = $1`, [id]))[0];
          if (!old) return notFound('partnership');
          const plan = new Plan();
          const citations = await q.query<Row>('SELECT id, source_id, person_id, event_id, partnership_id, child_id, parent_id, note, position FROM fh.citation WHERE partnership_id = $1 ORDER BY position', [id]);
          plan.statement('DELETE FROM fh.citation WHERE partnership_id = $1', [id], 2);
          plan.statement('DELETE FROM fh.partnership WHERE id = $1', [id], 1);
          plan.log({ table: 'partnership', rowId: id, action: 'delete', before: old, after: null, reason: auditReason(body) ?? null, detail: { citations } });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
    },

    async unsourcedLinks(page) {
      // (the ids settle names alike, so that no row is on two pages or on none)
      const window = (list: 'parentLinks' | 'partnerships'): string => (!page ? 'LIMIT 2000' : page.list && page.list !== list ? 'LIMIT 0' : `LIMIT ${page.limit} OFFSET ${page.offset}`);
      // a link graded 'rejected' is a claim that was turned down, and a step relation follows from a
      // marriage (which has its own sources): neither is asked for a source here
      const links = await db.query<Row>(
        `SELECT l.child_id, l.parent_id, l.kind, l.grade, l.is_possible, c.display_name AS child_name, p.display_name AS parent_name
           FROM fh.parent_link l JOIN fh.person c ON c.id = l.child_id JOIN fh.person p ON p.id = l.parent_id
          WHERE l.grade <> 'rejected' AND l.kind <> 'step' AND NOT EXISTS (SELECT 1 FROM fh.citation x WHERE x.child_id = l.child_id AND x.parent_id = l.parent_id)
          ORDER BY c.display_name, p.display_name, l.child_id, l.parent_id ${window('parentLinks')}`,
      );
      const partnerships = await db.query<Row>(
        `SELECT s.id, s.person_a_id, s.person_b_id, s.grade, a.display_name AS a_name, b.display_name AS b_name
           FROM fh.partnership s JOIN fh.person a ON a.id = s.person_a_id JOIN fh.person b ON b.id = s.person_b_id
          WHERE s.grade <> 'rejected' AND NOT EXISTS (SELECT 1 FROM fh.citation x WHERE x.partnership_id = s.id)
          ORDER BY a.display_name, b.display_name, s.id ${window('partnerships')}`,
      );
      const n = async (sql: string) => Number((await db.query<{ n: number | string }>(sql))[0].n);
      return {
        parentLinks: links.map((l) => ({ childId: l.child_id, childName: l.child_name, parentId: l.parent_id, parentName: l.parent_name, kind: l.kind, grade: l.grade, possible: l.is_possible })),
        partnerships: partnerships.map((s) => ({ id: s.id, a: s.person_a_id, aName: s.a_name, b: s.person_b_id, bName: s.b_name, grade: s.grade })),
        totals: {
          parentLinks: await n("SELECT count(*) AS n FROM fh.parent_link WHERE grade <> 'rejected' AND kind <> 'step'"),
          unsourcedParentLinks: await n("SELECT count(*) AS n FROM fh.parent_link l WHERE l.grade <> 'rejected' AND l.kind <> 'step' AND NOT EXISTS (SELECT 1 FROM fh.citation x WHERE x.child_id = l.child_id AND x.parent_id = l.parent_id)"),
          partnerships: await n("SELECT count(*) AS n FROM fh.partnership WHERE grade <> 'rejected'"),
          unsourcedPartnerships: await n("SELECT count(*) AS n FROM fh.partnership s WHERE s.grade <> 'rejected' AND NOT EXISTS (SELECT 1 FROM fh.citation x WHERE x.partnership_id = s.id)"),
        },
      };
    },

    async putSource(admin, body, n) {
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the source as JSON.');
      const nowMs = now();
      return write(() =>
        db.tx(async (q) => {
          const old = n === undefined ? undefined : (await q.query<SourceRow>(`SELECT ${SOURCE_COLUMNS.join(', ')} FROM fh.source WHERE number = $1`, [n]))[0];
          if (n !== undefined && !old) return notFound('source');
          const number = old ? old.number : Math.max(SITE_SOURCE_BASE, Number((await q.query<{ n: number | string | null }>('SELECT max(number) AS n FROM fh.source'))[0]?.n ?? 0)) + 1;
          const next: SourceRow = old ? { ...old } : { id: sourceIdOf(number), number, title: '', kind: 'other', url: '', says: '', quote: null, checked: 'opened', held_by: null, reference: null, branch_id: null, origin: 'admin', dead_link: false, wayback_url: null, copy_kept: false };
          if (body.title !== undefined || !old) {
            const title = asText(body.title, { min: 1, max: 300 });
            if (title === null) return refuse(400, 'invalid_input', 'A source needs a title (at most 300 characters).');
            next.title = title;
          }
          if (body.url !== undefined) {
            if (body.url === null || body.url === '') next.url = '';
            else next.url = asHttpUrl(body.url) ?? refuse(400, 'invalid_input', 'The link must be an http(s) address.');
          }
          for (const [key, column, max] of [['kind', 'kind', 40], ['says', 'says', 6000], ['quote', 'quote', 6000], ['checked', 'checked', 40], ['heldBy', 'held_by', 300], ['reference', 'reference', 300]] as const) {
            if (body[key] !== undefined) next[column] = text(body[key], max, key, max > 300);
          }
          const plan = new Plan();
          if (old) plan.update(SOURCE_SPEC, next);
          else plan.insert(SOURCE_SPEC, next, { position: number });
          plan.log({ table: 'source', rowId: next.id, action: old ? 'update' : 'create', before: old ? sourceOf(old) : null, after: sourceOf(next), reason: auditReason(body) ?? null });
          // (the page of one of the research's sources is not this site's to copy)
          if (next.url && next.url !== old?.url && number > SITE_SOURCE_BASE) await planCopyNote(q, plan, { n: number, url: next.url }, { accountId: admin.sub, at: new Date(nowMs).toISOString(), byAdmin: true });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
          return sourceOf(next);
        }),
      );
    },

    async addSourceFile(admin, n, body) {
      if (!isPlainObject(body) || !isId(body.uploadId)) return refuse(400, 'invalid_input', 'Say which upload becomes a file of this source: {uploadId, page?}.');
      const source = (await db.query<{ id: string }>('SELECT id FROM fh.source WHERE number = $1', [n]))[0];
      if (!source) return notFound('source');
      const upload = await deps.uploads.get(body.uploadId);
      if (!upload) return notFound('upload');
      // only a scan that came through the queue and was approved becomes part of a source
      if (upload.status !== 'approved' || !upload.approvedKey) return refuse(409, 'not_approved', 'That upload has not been approved. Approve the suggestion it came with first.');
      if (!deps.archive) return refuse(503, 'unavailable', 'The archive is not available.');
      const ext = UPLOAD_TYPES[upload.contentType] ?? 'bin';
      const fileId = `f${now().toString(36)}${randomBytes(5).toString('hex')}`;
      const key = `sources/scan-${source.id}-${fileId}.${ext}`;
      const pages = await db.query<{ n: number | string | null }>("SELECT max(page_number) AS n FROM fh.source_file WHERE source_id = $1 AND role = 'scan'", [source.id]);
      const page = typeof body.page === 'number' && Number.isInteger(body.page) && body.page >= 1 && body.page <= 9999 ? body.page : Number(pages[0]?.n ?? 0) + 1;
      // the file first: a row never names an object that is not there
      await deps.archive.importFrom(deps.blobs, upload.approvedKey, key);
      const row = { id: fileId, source_id: source.id, bucket: 'archive', s3_key: key, role: 'scan', page_number: page, content_type: upload.contentType, bytes: upload.size, sha256: null, original_name: upload.name, added_by: admin.sub };
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const plan = new Plan();
          plan.insert(SOURCE_FILE_SPEC, row);
          plan.log({ table: 'source_file', rowId: fileId, action: 'create', before: null, after: { source: n, page, type: upload.contentType, bytes: upload.size }, detail: { upload: upload.id } });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
      deps.log?.('admin_source_file_added', { source: n, by: admin.sub });
      return { id: fileId, source: n, role: 'scan', page, name: upload.name, type: upload.contentType, bytes: upload.size };
    },

    async reorderSourceFiles(_admin, n, body) {
      const order = isPlainObject(body) ? body.order : undefined;
      if (!Array.isArray(order) || !order.length || order.length > 500 || order.some((x) => typeof x !== 'string' || x.length > 80) || new Set(order).size !== order.length) return refuse(400, 'invalid_input', 'Send the files in their new order: {order: ["<file id>", …]}, each once.');
      const nowMs = now();
      const at = new Date(nowMs).toISOString();
      return write(() =>
        db.tx(async (q) => {
          const files = await q.query<{ id: string; page_number: number | null }>('SELECT id, page_number FROM fh.source_file WHERE source_id = $1', [sourceIdOf(n)]);
          if (!files.length) return notFound('source');
          const pageOf = new Map(files.map((f) => [f.id, f.page_number]));
          if ((order as string[]).some((id) => !pageOf.has(id))) return refuse(400, 'invalid_input', 'A file named is not a file of this source.');
          let moved = 0;
          for (let i = 0; i < order.length; i++) {
            if (Number(pageOf.get(order[i] as string)) === i + 1) continue;
            moved += await q.execute('UPDATE fh.source_file SET page_number = $2, updated_at = $3 WHERE id = $1', [order[i], i + 1, at]);
          }
          if (moved) await bumpTreeVersion(q, at);
          return moved;
        }),
      );
    },

    async reorderSourceFile(admin, fileId, body) {
      const page = isPlainObject(body) ? body.page : undefined;
      if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 9999) return refuse(400, 'invalid_input', 'page must be a whole number from 1.');
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const done = await q.execute('UPDATE fh.source_file SET page_number = $2, updated_at = $3 WHERE id = $1', [fileId, page, new Date(nowMs).toISOString()]);
          if (!done) return notFound('file');
          await bumpTreeVersion(q, new Date(nowMs).toISOString());
        }),
      );
      deps.log?.('admin_source_file_reordered', { by: admin.sub });
    },

    async addCitation(admin, body) {
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the citation as JSON.');
      const n = body.source;
      if (typeof n !== 'number' || !Number.isInteger(n)) return refuse(400, 'invalid_input', 'source must be a source number.');
      const targets = [body.personId, body.eventId, body.partnershipId, body.childId !== undefined || body.parentId !== undefined ? 'link' : undefined].filter((x) => x !== undefined && x !== null);
      if (targets.length !== 1) return refuse(400, 'invalid_input', 'A citation is for exactly one of: personId, eventId, partnershipId, or childId with parentId.');
      const note = text(body.note, 1000, 'The note', true);
      const id = `c${now().toString(36)}${randomBytes(5).toString('hex')}`;
      const row = { id, source_id: sourceIdOf(n), person_id: isId(body.personId) ? body.personId : null, event_id: typeof body.eventId === 'string' ? body.eventId : null, partnership_id: typeof body.partnershipId === 'string' ? body.partnershipId : null, child_id: isId(body.childId) ? body.childId : null, parent_id: isId(body.parentId) ? body.parentId : null, note, position: 1000 };
      if (targets[0] === 'link' && (!row.child_id || !row.parent_id)) return refuse(400, 'invalid_input', 'A citation on a parent link needs both childId and parentId.');
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          if (!(await q.query('SELECT 1 FROM fh.source WHERE id = $1', [row.source_id])).length) return notFound('source');
          const plan = new Plan();
          plan.insert({ table: 'fh.citation', key: ['id'], columns: Object.keys(row) }, row);
          plan.log({ table: 'citation', rowId: id, action: 'create', before: null, after: row });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
      return { id, source: n, personId: row.person_id, eventId: row.event_id, partnershipId: row.partnership_id, childId: row.child_id, parentId: row.parent_id, note: note ?? '' };
    },

    async deleteCitation(admin, id, body) {
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const old = (await q.query<Row>('SELECT id, source_id, person_id, event_id, partnership_id, child_id, parent_id, note, position FROM fh.citation WHERE id = $1', [id]))[0];
          if (!old) return notFound('citation');
          const plan = new Plan();
          plan.statement('DELETE FROM fh.citation WHERE id = $1', [id], 1);
          plan.log({ table: 'citation', rowId: id, action: 'delete', before: old, after: null, reason: auditReason(body) ?? null });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
    },

    async hide(admin, body, hidden, opts) {
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Say what: {kind, id, field?, reason}.');
      const kind = oneOf(body.kind, MODERATED, 'kind');
      const id = typeof body.id === 'string' && body.id.length <= 200 ? body.id : refuse(400, 'invalid_input', 'id is missing.');
      const reason = auditReason(body);
      if (hidden && !reason) return refuse(400, 'reason_required', 'Say why this is being hidden. The reason is kept.');
      const nowMs = now();
      const at = new Date(nowMs).toISOString();
      const stamp = [hidden ? at : null, hidden ? admin.sub : null, at];
      let target = id;
      // somebody who waits for an administrator to say who they are is decided about on the Identity page, and nowhere else
      if (isProvisional(id)) return notFound('person');
      if (kind === 'account') {
        // hiding an account is disabling it: instant, and undone by enabling it again
        if (id === admin.sub) return refuse(400, 'cannot_change_self', 'You cannot disable your own account.');
        if (!(await db.query('SELECT 1 FROM fh.account WHERE id = $1', [id])).length) return notFound('account');
        // whether this changes anything, for the notice: none when it was disabled (or enabled) already
        const was = await deps.auth.getUser(id).catch(() => null);
        // The row and the sessions first, so that they end even if the provider call fails half-way. An unlinked
        // account has no status to change (it has no person): the identity provider, which is disabled next,
        // refuses to renew its session.
        if (hidden) {
          await db.execute("UPDATE fh.account SET status = CASE WHEN person_id IS NULL THEN status ELSE 'disabled' END, updated_at = $2 WHERE id = $1", [id, at]);
          await deps.endSessions(id);
        }
        await deps.auth.setDisabled(id, hidden);
        if (hidden) await deps.tokens.revokeAllForUser(id);
        else await db.execute("UPDATE fh.account SET status = 'active', updated_at = $2 WHERE id = $1 AND status = 'disabled'", [id, at]);
        deps.forgetUser(id);
        await writeAudit(db, nowMs, admin, { action: hidden ? 'account-disabled' : 'account-enabled', kind: 'account', target: id, reason: reason ?? '', ...(opts?.via ? { detail: { via: opts.via } } : {}) });
        if (was && was.enabled === hidden) await deps.notices?.send(was.email || (await deps.notices.addressOf(id)), { kind: hidden ? 'account-disabled' : 'account-enabled' });
        return { kind, id, hidden };
      }
      await write(() =>
        db.tx(async (q) => {
          let done = 0;
          let treeChanged = true;
          if (kind === 'person') done = await q.execute('UPDATE fh.person SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE id = $1', [id, ...stamp]);
          else if (kind === 'media') done = await q.execute('UPDATE fh.media SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE id = $1', [id, ...stamp]);
          else if (kind === 'event') done = await q.execute('UPDATE fh.event SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE id = $1', [id, ...stamp]);
          else if (kind === 'journey') done = await q.execute('UPDATE fh.journey SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE id = $1', [id, ...stamp]);
          else if (kind === 'source-file') {
            done = await q.execute('UPDATE fh.source_file SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE id = $1', [id, ...stamp]);
            for (const f of await q.query<{ source_id: string }>('SELECT source_id FROM fh.source_file WHERE id = $1', [id])) await noteCopyKept(q, f.source_id);
          }
          else if (kind === 'upload') {
            done = await q.execute('UPDATE fh.attachment SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE id = $1', [id, ...stamp]);
            treeChanged = false;
          } else if (kind === 'suggestion') {
            done = await q.execute('UPDATE fh.suggestion SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE id = $1', [id, ...stamp]);
            await q.execute('UPDATE fh.attachment SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE suggestion_id = $1', [id, ...stamp]);
            treeChanged = false;
          } else {
            const field = oneOf(body.field, PERSON_FIELDS, 'field');
            target = `${id}/${field}`;
            if (!(await q.query('SELECT 1 FROM fh.person WHERE id = $1', [id])).length) return notFound('person');
            await q.execute('DELETE FROM fh.hidden_field WHERE person_id = $1 AND field = $2', [id, field]);
            if (hidden) await q.execute('INSERT INTO fh.hidden_field (person_id, field, hidden_at, hidden_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $3, $3)', [id, field, at, admin.sub]);
            done = 1;
          }
          if (!done) return notFound(kind);
          if (treeChanged) await bumpTreeVersion(q, at);
          await writeAudit(q, nowMs, admin, { action: hidden ? 'hidden' : 'unhidden', kind, target, reason: reason ?? '' });
        }),
      );
      deps.log?.(hidden ? 'admin_hidden' : 'admin_unhidden', { kind, by: admin.sub });
      return { kind, id, hidden };
    },

    async remove(admin, body) {
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Say what: {kind, id, field?, reason}.');
      const kind = oneOf(body.kind, MODERATED, 'kind');
      const id = typeof body.id === 'string' && body.id.length <= 200 ? body.id : refuse(400, 'invalid_input', 'id is missing.');
      const reason = auditReason(body);
      if (!reason) return refuse(400, 'reason_required', 'Say why this is being removed. The reason is kept; the content is not.');
      const nowMs = now();
      const at = new Date(nowMs).toISOString();
      let versions = 0;
      let detail: Record<string, number | boolean | string> = {};
      let target = id;
      const ctx: RemovalContext = { actor: actorOf(admin), by: admin.sub, nowMs };
      if (isProvisional(id)) return notFound('person');

      if (kind === 'upload' || kind === 'suggestion') return refuse(400, 'invalid_input', 'Uploads and suggestions are removed with their own routes: /api/admin/uploads/{id}/remove and /api/admin/suggestions/{id}/remove.');

      if (kind === 'account') {
        if (id === admin.sub) return refuse(400, 'cannot_change_self', 'You cannot remove your own account.');
        const [row] = await db.query<{ email: string }>('SELECT email FROM fh.account WHERE id = $1', [id]);
        if (!row) return notFound('account');
        // the address the notice goes to, read while the identity still exists
        const address = (await deps.notices?.addressOf(id)) ?? null;
        // sessions and agent tokens end first; then the row and the identity together, the identity last and inside the
        // transaction: should either fail, both are still there (disabled) and it can be done again. The person row stays.
        await db.execute("UPDATE fh.account SET status = CASE WHEN person_id IS NULL THEN status ELSE 'disabled' END, updated_at = $2 WHERE id = $1", [id, at]);
        await deps.endSessions(id);
        await deps.auth.setDisabled(id, true).catch(() => undefined);
        await deps.tokens.revokeAllForUser(id);
        // what it added while it waited goes with it, the files first: if the store refuses, the rows still say where they are
        const files = await filesOfPlace(db, id);
        for (const key of files) versions += await removeObject(deps.blobs, key, false);
        let late: string[] = [], asked: string[] = [];
        // What it added about its member's own page stays as it is, with the contributions it was sent with (an account that
        // is gone is named by nobody's row: core/story.ts `queue`): approved, it is part of the record, and what waits is still an administrator's to decide.
        await db.tx(async (q) => {
          asked = (await q.query<{ id: string }>('SELECT id FROM fh.identity_request WHERE account_id = $1', [id])).map((r) => r.id);
          late = (await filesOfPlace(q, id)).filter((key) => !files.includes(key));
          await dropPlace(q, id, at);
          await q.execute('DELETE FROM fh.identity_request WHERE account_id = $1', [id]);
          await q.execute('DELETE FROM fh.account WHERE id = $1', [id]);
          await forgetAddress(q, id, at);
          await writeAudit(q, nowMs, admin, { action: 'account-removed', kind: 'account', target: id, reason });
          await deps.auth.deleteUser(id);
        });
        for (const key of late) await removeObject(deps.blobs, key, false);
        for (const r of asked) await deps.settled?.(r);
        // (a registration that was never finished may still be held by a browser: whoever has the address next is not its business)
        await deps.registrationGone?.(row.email);
        deps.forgetUser(id);
        deps.log?.('admin_removed', { kind, by: admin.sub });
        await deps.notices?.send(address, { kind: 'account-removed' });
        return { kind, id, versions, detail };
      }

      if (kind === 'media') {
        const row = (await db.query<Row>('SELECT s3_key, avatar_s3_key FROM fh.media WHERE id = $1', [id]))[0];
        if (!row) return notFound('picture');
        const shared = async (key: unknown) => key !== null && (await db.query('SELECT 1 FROM fh.media WHERE id <> $1 AND (s3_key = $2 OR avatar_s3_key = $2)', [id, key])).length > 0;
        // the files first, every stored version: if the store refuses, the row still says where they are
        versions += await removeObject(deps.blobs, row.s3_key as string, await shared(row.s3_key));
        versions += await removeObject(deps.blobs, row.avatar_s3_key as string | null, await shared(row.avatar_s3_key));
        await write(() =>
          db.tx(async (q) => {
            await q.execute('DELETE FROM fh.media_person WHERE media_id = $1', [id]);
            await q.execute('DELETE FROM fh.media_journey WHERE media_id = $1', [id]);
            await q.execute('DELETE FROM fh.media WHERE id = $1', [id]);
            await forgetPicture(q, id, ctx);
            await bumpTreeVersion(q, at);
            await writeAudit(q, nowMs, admin, { action: 'removed', kind, target: id, reason, detail: { versions } });
          }),
        );
      } else if (kind === 'journey') {
        // the journey and what ties it to people, sources, pictures and chapters; those themselves stay
        await write(() =>
          db.tx(async (q) => {
            if (!(await q.query('SELECT 1 FROM fh.journey WHERE id = $1', [id])).length) return notFound('journey');
            const plan = new Plan();
            planDeleteJourney(plan, id);
            await plan.applyIn(q, { actor: actorOf(admin), nowMs });
            await forgetJourney(q, id, ctx);
            await writeAudit(q, nowMs, admin, { action: 'removed', kind, target: id, reason });
          }),
        );
      } else if (kind === 'event') {
        // one line of a life (a timeline entry, a home, something a member added about themselves)
        await write(() =>
          db.tx(async (q) => {
            const kept = (await removeEvent(q, id, ctx)) ?? notFound('entry');
            await bumpTreeVersion(q, at);
            await writeAudit(q, nowMs, admin, { action: 'removed', kind, target: id, reason, ...(kept.like ? { detail: { like: kept.like } } : {}) });
          }),
        );
      } else if (kind === 'source-file') {
        const row = (await db.query<Row>('SELECT source_id, bucket, s3_key FROM fh.source_file WHERE id = $1', [id]))[0];
        if (!row) return notFound('file');
        const shared = (await db.query('SELECT 1 FROM fh.source_file WHERE id <> $1 AND bucket = $2 AND s3_key = $3', [id, row.bucket, row.s3_key])).length > 0;
        versions += await removeObject(row.bucket === 'data' ? deps.blobs : deps.archive, row.s3_key as string, shared);
        await write(() =>
          db.tx(async (q) => {
            await q.execute('DELETE FROM fh.source_file WHERE id = $1', [id]);
            await noteCopyKept(q, String(row.source_id));
            await scrubLog(q, 'source_file', [id], at);
            await bumpTreeVersion(q, at);
            await writeAudit(q, nowMs, admin, { action: 'removed', kind, target: id, reason, detail: { versions } });
          }),
        );
      } else if (kind === 'person') {
        if (!isId(id) || !(await db.query('SELECT 1 FROM fh.person WHERE id = $1', [id])).length) return notFound('person');
        if ((await db.query('SELECT 1 FROM fh.account WHERE person_id = $1', [id])).length) return refuse(409, 'has_account', 'This person has an account. Remove the account, or link it to someone else, first.');
        // pictures that show nobody else are left for the admin to decide on; they are named in the answer
        const alone = await db.query<{ media_id: string }>('SELECT mp.media_id FROM fh.media_person mp WHERE mp.person_id = $1 AND NOT EXISTS (SELECT 1 FROM fh.media_person o WHERE o.media_id = mp.media_id AND o.person_id <> $1)', [id]);
        await write(() =>
          db.tx(async (q) => {
            detail = { ...(await removePerson(q, id, ctx)), picturesShowingOnlyThem: alone.length };
            await writeAudit(q, nowMs, admin, { action: 'removed', kind, target: id, reason, detail });
          }),
        );
      } else {
        // one field of a person: the value goes from the record and from everything that kept a copy of it
        const field = oneOf(body.field, PERSON_FIELDS, 'field');
        if (field === 'media' || field === 'photo') return refuse(400, 'invalid_input', 'Pictures are removed as pictures: {kind: "media", id}.');
        target = `${id}/${field}`;
        await write(() =>
          db.tx(async (q) => {
            if (!(await removeField(q, id, field, ctx))) return notFound('person');
            await bumpTreeVersion(q, at);
            await writeAudit(q, nowMs, admin, { action: 'removed', kind, target, reason });
          }),
        );
      }
      // the scans sent with suggestions about it (core/removed.ts); one the store does not give up now stays hidden, listed
      // for the administrators, and goes with the next removal
      let [files, left] = [0, 0];
      for (const upload of await blankedFiles(db)) {
        try {
          versions += (await deps.removeAttachment(admin, upload, { reason })).versions;
          files++;
        } catch (e) {
          left++;
          deps.log?.('removed_attachment_left', { name: e instanceof Error ? e.name : 'unknown' });
        }
      }
      if (files || left) detail = { ...detail, attachments: files, ...(left ? { attachmentsLeft: left } : {}) };
      deps.log?.('admin_removed', { kind, versions, attachments: files, by: admin.sub });
      return { kind, id, versions, detail };
    },

    async hidden() {
      const people = await db.query<Row>(`SELECT id, display_name, hidden_at, hidden_by FROM fh.person WHERE hidden_at IS NOT NULL AND ${notProvisional('id')} ORDER BY hidden_at DESC`);
      const fields = await db.query<Row>('SELECT h.person_id, p.display_name, h.field, h.hidden_at, h.hidden_by FROM fh.hidden_field h JOIN fh.person p ON p.id = h.person_id ORDER BY h.hidden_at DESC');
      const media = await db.query<Row>('SELECT id, caption, hidden_at, hidden_by FROM fh.media WHERE hidden_at IS NOT NULL ORDER BY hidden_at DESC');
      const files = await db.query<Row>('SELECT f.id, f.source_id, f.role, f.page_number, f.original_name, f.hidden_at, f.hidden_by FROM fh.source_file f WHERE f.hidden_at IS NOT NULL ORDER BY f.hidden_at DESC');
      const uploads = await db.query<Row>('SELECT id, name, suggestion_id, hidden_at, hidden_by FROM fh.attachment WHERE hidden_at IS NOT NULL ORDER BY hidden_at DESC');
      const suggestions = await db.query<Row>('SELECT id, summary, hidden_at, hidden_by FROM fh.suggestion WHERE hidden_at IS NOT NULL ORDER BY hidden_at DESC');
      const journeys = await db.query<Row>('SELECT id, title, hidden_at, hidden_by FROM fh.journey WHERE hidden_at IS NOT NULL ORDER BY hidden_at DESC');
      const events = await db.query<Row>('SELECT e.id, e.person_id, p.display_name, e.kind, e.date_text, e.place_text, e.text, e.origin, e.hidden_at, e.hidden_by FROM fh.event e JOIN fh.person p ON p.id = e.person_id WHERE e.hidden_at IS NOT NULL ORDER BY e.hidden_at DESC');
      // who is in each hidden picture, so that a person's page lists only their own
      const inPictures = media.length ? await db.query<Row>('SELECT mp.media_id, mp.person_id, p.display_name FROM fh.media_person mp JOIN fh.person p ON p.id = mp.person_id WHERE mp.media_id IN (SELECT id FROM fh.media WHERE hidden_at IS NOT NULL) ORDER BY mp.position') : [];
      // why each was hidden: the reason given the last time it was (the history keeps every one)
      const reasons = new Map<string, string>();
      for (const r of await db.query<Row>("SELECT table_name, row_id, reason FROM fh.change_log WHERE action IN ('hidden', 'account-disabled') ORDER BY id")) reasons.set(`${r.table_name}|${r.row_id}`, typeof r.reason === 'string' ? r.reason : '');
      const when = (r: Row, kind: string, target: unknown = r.id) => ({ hiddenAt: iso(r.hidden_at as Date), hiddenBy: r.hidden_by, reason: reasons.get(`${kind}|${String(target)}`) ?? '' });
      return {
        people: people.map((r) => ({ id: r.id, name: r.display_name, ...when(r, 'person') })),
        fields: fields.map((r) => ({ personId: r.person_id, name: r.display_name, field: r.field, ...when(r, 'field', `${r.person_id}/${r.field}`) })),
        media: media.map((r) => ({ id: r.id, caption: r.caption ?? '', people: inPictures.filter((p) => p.media_id === r.id).map((p) => ({ id: p.person_id, name: p.display_name })), ...when(r, 'media') })),
        events: events.map((r) => ({ id: r.id, personId: r.person_id, name: r.display_name, kind: r.kind, date: r.date_text ?? '', place: r.place_text ?? '', text: r.text ?? '', origin: r.origin, ...when(r, 'event') })),
        sourceFiles: files.map((r) => ({ id: r.id, source: Number(String(r.source_id).slice(1)), role: r.role, page: r.page_number, name: r.original_name ?? '', ...when(r, 'source-file') })),
        uploads: uploads.map((r) => ({ id: r.id, name: r.name, suggestionId: r.suggestion_id, ...when(r, 'upload') })),
        suggestions: suggestions.map((r) => ({ id: r.id, summary: r.summary, ...when(r, 'suggestion') })),
        journeys: journeys.map((r) => ({ id: r.id, title: r.title, ...when(r, 'journey') })),
      };
    },

    async changes(opts) {
      const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
      const where: string[] = [];
      const params: unknown[] = [];
      const add = (sql: string, value: unknown) => {
        params.push(value);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (opts.table) add('table_name = ?', opts.table);
      if (opts.rowId) add('row_id = ?', opts.rowId);
      if (opts.before) add('id < ?', opts.before);
      params.push(limit);
      const rows = await db.query<Row>(`SELECT * FROM fh.change_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT $${params.length}`, params);
      return rows.map((r) => ({
        id: String(r.id),
        at: iso(r.at as Date) ?? '',
        by: (r.account_id as string | null) ?? null,
        actor: String(r.actor),
        table: String(r.table_name),
        rowId: String(r.row_id),
        action: String(r.action),
        before: r.before ?? null,
        after: r.after ?? null,
        suggestionId: (r.suggestion_id as string | null) ?? null,
        reason: (r.reason as string | null) ?? null,
        undoneAt: iso(r.undone_at as Date | null),
        undoes: (r.undoes as string | null) ?? null,
        canUndo: r.actor !== 'import' && (UNDOABLE.has(String(r.table_name)) || (isPlainObject(r.detail) && isFactType(r.detail.type))) && r.undone_at === null && r.action !== 'merge' && r.action !== 'undo' && (r.before !== null || r.after !== null),
        ...(r.table_name === 'web-file' && isPlainObject(r.detail) ? { fetch: { outcome: String(r.detail.outcome), via: String(r.detail.via), ...(typeof r.detail.from === 'string' ? { from: r.detail.from } : {}) } } : {}),
        // which assistant was given the administrator right, or lost it, by its name (an older entry has none to say)
        ...(r.action === 'assistant-admin-changed' && isPlainObject(r.detail) ? { right: { on: r.detail.on === true, one: 'connection' in r.detail || 'token' in r.detail, name: typeof r.detail.name === 'string' ? r.detail.name : null, ...sendsTo(r.detail) } } : {}),
        ...(r.action === 'assistant-connected' && isPlainObject(r.detail) ? { connected: { token: 'token' in r.detail, name: typeof r.detail.name === 'string' ? r.detail.name : null, ...sendsTo(r.detail) } } : {}),
        ...(r.table_name === 'invite' && isPlainObject(r.detail) && typeof r.detail.person === 'string' ? { invited: { personId: r.detail.person, to: typeof r.detail.to === 'string' ? r.detail.to : null } } : {}),
      }));
    },

    async undo(admin, changeId, body) {
      const force = isPlainObject(body) && body.force === true;
      const reason = auditReason(body);
      const nowMs = now();
      const at = new Date(nowMs).toISOString();
      const out = await write(() =>
        db.tx(async (q) => {
          const entry = (await q.query<Row>('SELECT * FROM fh.change_log WHERE id = $1', [changeId]))[0];
          if (!entry) return notFound('change');
          const table = String(entry.table_name);
          const rowId = String(entry.row_id);
          if (entry.undone_at !== null) return refuse(409, 'already_undone', 'That change has already been taken back.');
          const isFact = isPlainObject(entry.detail) && isFactType(entry.detail.type);
          if ((!UNDOABLE.has(table) && !isFact) || entry.action === 'merge' || entry.action === 'undo' || (entry.before === null && entry.after === null)) {
            return refuse(409, 'not_undoable', 'That change cannot be taken back from here.');
          }
          // What the import wrote comes from the research files: taking it back here would only last
          // until the next import (and for a new row would delete it). It is changed in the files, or hidden.
          if (entry.actor === 'import') return refuse(409, 'not_undoable', 'That change came from the import of the research files. Change the files and import again, or hide the record.');
          // one undo wins: the entry is marked first, and only if nobody has marked it
          if (!(await q.execute('UPDATE fh.change_log SET undone_at = $2, undone_by = $3, updated_at = $2 WHERE id = $1 AND undone_at IS NULL', [changeId, at, admin.sub]))) return refuse(409, 'already_undone', 'That change has already been taken back.');
          const plan = new Plan();
          const stale = () => refuse(409, 'changed_since', 'The record has been changed again since. Look at it first; send {force: true} to put the earlier state back anyway.');
          // Changed again since? A later entry for the same row that still stands (not itself taken
          // back), or the undo of an earlier one, means the record is no longer as this entry left it.
          const later = await q.query(
            "SELECT 1 FROM fh.change_log WHERE table_name = $1 AND row_id = $2 AND id > $3 AND ((action <> 'undo' AND undone_at IS NULL) OR (action = 'undo' AND undoes < $3)) LIMIT 1",
            [table, rowId, changeId],
          );
          if (later.length && !force) return stale();

          if (isFact) {
            try {
              await planFactUndo(q, plan, entry, changeId);
            } catch (e) {
              if (e instanceof FactAdminError) return refuse(e.status, e.code, e.message);
              throw e;
            }
          } else if (table === 'person') {
            const current = (await loadPeopleFull(q, [rowId])).people.get(rowId) ?? null;
            if (entry.before === null) {
              if ((await q.query('SELECT 1 FROM fh.account WHERE person_id = $1', [rowId])).length) return refuse(409, 'has_account', 'This person has an account by now.');
              await planDeletePerson(q, plan, rowId);
              plan.log({ table, rowId, action: 'undo', before: current ? comparable(current) : null, after: null, undoes: changeId });
            } else {
              await planPeople(q, plan, [entry.before as Person], { action: 'undo', undoes: changeId, siteEdit: { by: admin.sub, at } });
            }
          } else if (table === 'person-names') {
            const was = isPlainObject(entry.before) ? entry.before : {};
            const cols = [...Object.values(PART_COLUMNS), 'birth_surname'].filter((c) => c in was);
            const current = (await q.query<Row>(`SELECT ${PART_ROW_COLUMNS} FROM fh.person WHERE id = $1`, [rowId]))[0];
            if (!current || !cols.length) return stale();
            const marks = Object.fromEntries(Object.entries(marksOf(current.site_fields)).filter(([k]) => !isPartMark(k)));
            if (isPlainObject(was.part_marks)) Object.assign(marks, was.part_marks);
            // the log holds first and middle names as the page read them; where no mark says they were set, the columns hold a copy of what the name says
            const back: Row = { ...current, ...Object.fromEntries(cols.map((c) => [c, was[c] ?? null])), site_fields: marks };
            if (isPlainObject(was.part_marks)) {
              const { given_names, middle_names, birth_middle_names } = storedColumns(back);
              Object.assign(back, { given_names, middle_names, birth_middle_names });
            }
            plan.statement(`UPDATE fh.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, site_fields = $${cols.length + 2} WHERE id = $1`, [rowId, ...cols.map((c) => back[c] ?? null), Object.keys(marks).length ? marks : null], 1);
            const { site_fields: _marks, display_name: _name, ...shown } = current;
            plan.log({ table, rowId, action: 'undo', before: shown, after: was, undoes: changeId });
          } else if (table === 'person-profile') {
            // About and the birth surname as they were (the person's own row, beside the record)
            const was = isPlainObject(entry.before) ? entry.before : {};
            const current = (await q.query<Row>('SELECT about, about_by, birth_surname FROM fh.person WHERE id = $1', [rowId]))[0];
            if (!current) return stale();
            const cols = ['about', 'about_by', 'birth_surname'].filter((c) => c in was);
            if (cols.length) plan.statement(`UPDATE fh.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [rowId, ...cols.map((c) => was[c] ?? null)], 1);
            if (cols.includes('birth_surname')) await planNameParts(q, plan, rowId, { birthSurname: (was.birth_surname as string | null) ?? null }, { by: admin.sub, at });
            plan.log({ table, rowId, action: 'undo', before: current, after: was, undoes: changeId });
          } else if (table === 'journey') {
            const current = (await loadJourneyRecords(q, [rowId])).get(rowId) ?? null;
            if (entry.before === null) {
              // it was made by this entry: it goes again
              if (!current) return stale();
              planDeleteJourney(plan, rowId);
              plan.log({ table, rowId, action: 'undo', before: current.record, after: null, undoes: changeId });
            } else {
              await planJourney(q, plan, entry.before as JourneyRecord, { action: 'undo', undoes: changeId, before: current, origin: 'site' });
            }
          } else if (table === 'source') {
            const current = (await q.query<SourceRow>(`SELECT ${SOURCE_COLUMNS.join(', ')} FROM fh.source WHERE id = $1`, [rowId]))[0];
            if (entry.before === null) {
              if (!current) return stale();
              if ((await q.query('SELECT 1 FROM fh.citation WHERE source_id = $1', [rowId])).length && !force) return refuse(409, 'changed_since', 'That source is cited by now. Send {force: true} to remove it and its citations.');
              // a story's marks are its text, which is not changed from here; and the number would be given to another source
              const n = current.number;
              const told = await q.query<Row>('SELECT title, body_md, general_sources FROM fh.story WHERE body_md LIKE $1 OR general_sources IS NOT NULL', [`%[^${n}]%`]);
              const by = told.find((s) => (Array.isArray(s.general_sources) && s.general_sources.includes(n)) || (typeof s.body_md === 'string' && storyMdRefs(s.body_md).sources.includes(n)));
              if (by) return refuse(409, 'in_use', `The story “${String(by.title)}” rests on that source. Take it out of the story first.`);
              const life = (await q.query<Row>('SELECT display_name, narrative FROM fh.person WHERE narrative LIKE $1', [`%[^${n}]%`])).find((p) => storyMdRefs(String(p.narrative)).sources.includes(n));
              if (life) return refuse(409, 'in_use', `The life story of ${String(life.display_name)} marks that source. Take the mark out of the text first.`);
              plan.statement('DELETE FROM fh.citation WHERE source_id = $1', [rowId], 5);
              plan.statement('DELETE FROM fh.source_file WHERE source_id = $1', [rowId], 2);
              // the number may be given to another source, whose page has not been fetched
              plan.statement('DELETE FROM fh.source_fetch WHERE source_id = $1', [rowId], 1);
              plan.statement('DELETE FROM fh.source WHERE id = $1', [rowId], 1);
            } else if (current) {
              plan.update(SOURCE_SPEC, sourceRow(entry.before as Source, () => false));
            } else return stale();
            plan.log({ table, rowId, action: 'undo', before: current ? sourceOf(current) : null, after: entry.before ?? null, undoes: changeId });
          } else {
            // a parent link or a partnership: the row as it was goes back (or goes away)
            const spec = table === 'parent_link' ? { table: 'fh.parent_link', key: ['child_id', 'parent_id'], columns: LINK_COLUMNS } : { table: 'fh.partnership', key: ['id'], columns: PARTNERSHIP_COLUMNS };
            const key = (table === 'parent_link' ? (entry.after ?? entry.before) : { id: rowId }) as Row;
            const where = spec.key.map((k, i) => `${k} = $${i + 1}`).join(' AND ');
            const params = spec.key.map((k) => key[k]);
            const current = (await q.query<Row>(`SELECT ${spec.columns.join(', ')} FROM ${spec.table} WHERE ${where}`, params))[0];
            if (entry.before === null) {
              if (!current) return stale();
              plan.statement(table === 'parent_link' ? 'DELETE FROM fh.citation WHERE child_id = $1 AND parent_id = $2' : 'DELETE FROM fh.citation WHERE partnership_id = $1', params, 2);
              plan.statement(`DELETE FROM ${spec.table} WHERE ${where}`, params, 1);
            } else if (current) plan.update(spec, entry.before as Row, { origin: 'site' });
            else {
              plan.insert(spec, entry.before as Row, { origin: 'site' });
              // the citations that went with it come back, where their sources are still in the record
              const kept = isPlainObject(entry.detail) && Array.isArray(entry.detail.citations) ? (entry.detail.citations as Row[]).filter((c) => isPlainObject(c) && typeof c.id === 'string' && typeof c.source_id === 'string') : [];
              if (kept.length) {
                const sources = new Set((await q.query<{ id: string }>(`SELECT id FROM fh.source WHERE id IN (${kept.map((_c, i) => `$${i + 1}`).join(', ')})`, kept.map((c) => c.source_id))).map((r) => r.id));
                const there = new Set((await q.query<{ id: string }>(`SELECT id FROM fh.citation WHERE id IN (${kept.map((_c, i) => `$${i + 1}`).join(', ')})`, kept.map((c) => c.id))).map((r) => r.id));
                for (const c of kept) if (sources.has(String(c.source_id)) && !there.has(String(c.id))) plan.insert(CITATION_ROW_SPEC, c);
              }
            }
            plan.log({ table, rowId, action: 'undo', before: current ?? null, after: entry.before ?? null, undoes: changeId });
          }
          // why it was taken back, when the administrator said
          if (reason) plan.reasonForAll(reason);
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
          return { undone: changeId, table, rowId };
        }),
      );
      deps.log?.('admin_undo', { table: out.table, by: admin.sub });
      return out;
    },
  };
}

/** How a source file is delivered: always as a download, with the type its stored name implies. */
export function fileDelivery(key: string, name: string | null): { contentType: string; disposition: string } {
  const { contentType } = copyDelivery(key);
  const safe = (name ?? key.slice(key.lastIndexOf('/') + 1)).replace(/[^A-Za-z0-9 ._()-]/g, '_').slice(0, 120) || 'file';
  return { contentType, disposition: `attachment; filename="${safe}"` };
}
