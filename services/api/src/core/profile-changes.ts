/**
 * "Edit profile": changes to the fields of a person's page, made from the page itself.
 *
 * Phase 1 (docs/spec.md, "Edit profile"): a member changes their OWN page — the header (name, birth
 * surname, other names, sex, the portrait among their pictures), About, Born, homes, life events
 * and work — and says how they know (a link, a written citation, a source already in the record, or
 * "I know this myself"). What a member whose link an administrator has confirmed says about
 * themselves applies at once; a member whose link is only self-confirmed waits for an administrator.
 * An administrator's change applies at once, to anyone. A change about anyone else is refused (403).
 *
 * Every change is one suggestion of kind `profile` (core/suggestions.ts `create` with `profile`):
 * one that applies at once is stored already approved, in the same transaction that applies it, so
 * the change log's entries all carry its id. One that waits is applied by the administrator's
 * decision through the same planner (`planProfileChange`).
 *
 * The planner writes through the record's own writers, so the marks the import respects are the
 * same whoever writes: the person record through `planPeople` (fields marked in `site_fields`),
 * names, milestones and work through `planFact`, homes through `planLifeEvent`.
 */
import { randomBytes } from 'node:crypto';
import type { FactType, ReadFact } from '../db/facts';
import { FACTS, FactError, MILESTONE_KINDS, attachSources, factOut, loadFact, newFactId, organizationIndex, planDeleteFact, planFact, readFact } from '../db/facts';
import { JOURNEY_SOURCE_BASE as SITE_SOURCE_BASE, SOURCE_SPEC } from '../db/importer';
import { planLifeEvent } from '../db/life-writer';
import { planPeople } from '../db/people-writer';
import { canonical, livedPlaces, mediaFileOf, placeIdOf, placeName, sourceIdOf, sourceRow, yearIn } from '../db/records';
import { Plan, selectIn } from '../db/sync';
import type { Actor, TableSpec } from '../db/sync';
import { loadPeopleFull } from '../db/tree-store';
import type { Db, Queryable, Row } from '../db/types';
import type { DocStore } from '../db/documents';
import type { KV } from '../ports';
import type { NoticeService, ProfileMessage } from './notices';
import { organizationsById } from './facts';
import type { Approver, Needs, WhoApproves } from './profile-approvals';
import { agreedOf, approversOf, needsNow, whoApproves } from './profile-approvals';
import { patchContext, validatePatch } from './overlays';
import { PatchError, applyOps } from './patch';
import { iso } from './profile';
import { allowToday } from './rate';
import type { PersonBrief, Snapshot, TreeService } from './snapshot';
import { briefById } from './snapshot';
import { looksLikeStreetAddress } from './story';
import type { SuggestionService } from './suggestions';
import type { Person, SessionUser, Source } from './types';
import { asHttpUrl, asText, isId, isPlainObject } from './validate';

// ---------------------------------------------------------------------------------------------
// shapes
// ---------------------------------------------------------------------------------------------

/** How the sender knows. Phase 2 adds `upload` and `picture`. */
export type SourceRef =
  | { kind: 'link'; url: string; title: string; quote?: string }
  | { kind: 'citation'; title: string; citation: string; quote?: string; sourceKind?: string }
  | { kind: 'existing'; n: number; note?: string }
  | { kind: 'self'; note?: string };

export interface DatePlace {
  d?: string | null;
  p?: string | null;
  /** From the place control: the modern country and region of `p`. */
  cc?: string;
  rg?: string;
}

export const PROFILE_NAME_KINDS = ['birth', 'married', 'alias', 'spelling', 'nickname'] as const;
export type ProfileNameKind = (typeof PROFILE_NAME_KINDS)[number];
/** Kinds of life event a page offers (a census or a residence milestone is the research's). */
export const LIFE_EVENT_KINDS = MILESTONE_KINDS.filter((k) => k !== 'census' && k !== 'residence');

export interface LifeItemIn {
  type: 'home' | 'event' | 'work';
  /** event: one of LIFE_EVENT_KINDS. */
  kind?: string;
  /** event and work: what it was ("Teacher", "Confirmed at St Mary's"). */
  title?: string;
  /** The date as written ("about 1998", "3 May 2001"); for work, when it began. */
  date?: string;
  /** When it ended, as written (event, work). */
  end?: string;
  /** home: the first and last year of the stay. */
  fromYear?: number;
  toYear?: number;
  /** A town (never a street address): text, or {name, cc, rg} from the place control. */
  place?: string | { name: string; cc?: string; rg?: string };
  /** A sentence in the person's own words. */
  text?: string;
  /** work, event: the employer, school, church… by name. */
  organization?: string;
}

export type ProfileOp =
  | { op: 'fields'; fields: { name?: string; sex?: 'M' | 'F' | 'U'; birthSurname?: string | null; about?: string | null; born?: DatePlace }; was: Record<string, unknown> }
  | { op: 'name-add'; name: { kind: ProfileNameKind; full: string; fromYear?: number } }
  | { op: 'name-remove'; id: string; reason: string }
  | { op: 'life-add'; item: LifeItemIn }
  | { op: 'life-edit'; id: string; item: LifeItemIn; was?: Record<string, unknown> }
  | { op: 'life-remove'; id: string; reason: string }
  | { op: 'portrait'; mediaId: string };

export interface ProfileChange {
  op: ProfileOp;
  sources: SourceRef[];
  /** A few words for whoever looks at it (at most 600 characters). */
  note?: string;
}

export interface Field<T> {
  value: T;
  /** Source numbers cited for this field (citations of the field, and for a name or a date the record's own sources). */
  sources: number[];
  /** An administrator has hidden the field: it is not offered for editing. */
  hidden?: true;
  /** When the field was last changed on the site (it is then kept by the import). */
  setOnSite?: string;
  editable: boolean;
  /** What happens when the caller changes or empties this field: it shows at once, or an administrator checks it first. Setting an empty field is always new information. */
  onChange: Outcome;
  /** born only: the same for the date (d) and the place (p) on their own. */
  parts?: { d: Outcome; p: Outcome };
}

export type Outcome = 'at-once' | 'admin';

export interface LifeItem {
  id: string;
  type: 'home' | 'event' | 'work';
  kind: string;
  title: string;
  date: string;
  end: string;
  fromYear: number | null;
  toYear: number | null;
  place: string;
  text: string;
  organization: string;
  sources: number[];
  /** research: written by the family research (not changed here: "Tell us this is wrong"). self: added by the person. site: added on the site by someone else. */
  origin: 'research' | 'self' | 'site';
  editable: boolean;
  /** What happens when the caller changes or removes this line. */
  onChange?: Outcome;
  /** Added from "My story" and waiting for an administrator (shown to its author and administrators). */
  pending?: true;
}

export interface ChangeView {
  id: string;
  summary: string;
  op: ProfileOp;
  sources: SourceRef[];
  created: string;
  by: { name: string; mine: boolean };
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  /** The people who may still agree besides an administrator (empty when only an administrator answers). */
  waitingOn: PersonBrief[];
  note?: string;
  decidedRole?: string;
  decidedAt?: string;
  canWithdraw: boolean;
  /** While it waits: who answers now (an administrator once the person has agreed to a critical change). */
  needs?: Needs;
  /** The person (or a parent) has agreed; it waits for an administrator as well. */
  agreed?: true;
}

export interface ProfileEdit {
  person: PersonBrief;
  /** The caller's own page. */
  mine: boolean;
  can: {
    edit: boolean;
    why?: 'not_own_page' | 'link_unconfirmed';
    outcome: 'at-once' | 'admin';
    /** Someone else's page: who agrees to a change (`needs`), and those people. */
    approval?: { needs: Needs; by: PersonBrief[] };
  };
  header: {
    name: Field<string>;
    birthSurname: Field<string | null>;
    sex: Field<'M' | 'F' | 'U'>;
    names: { id: string; kind: string; full: string; fromYear: number | null; sources: number[]; origin: string; editable: boolean; onChange: Outcome }[];
    portrait: string | null;
    pictures: { mediaId: string; caption: string; photo: string | null; url: string | null; chosen: boolean; canBePortrait: boolean }[];
  };
  about: Field<string | null> & { by: PersonBrief | null; own: boolean };
  born: Field<DatePlace>;
  /** Read only in phase 1. */
  died: Field<{ d?: string; p?: string }>;
  buried: Field<{ p?: string; u?: string }>;
  life: LifeItem[];
  sources: Record<string, { n: number; title: string; kind?: string; url?: string; checked?: string }>;
  /** Changes to this page that are waiting: the caller's own (an administrator sees all). */
  pending: ChangeView[];
}

/** A refusal with the HTTP status and code the route passes on (and anything else for the answer's body). */
export class ProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ProfileError';
  }
}

const refuse = (status: number, code: string, message: string, extra?: Record<string, unknown>): never => {
  throw new ProfileError(status, code, message, extra);
};
const invalid = (message: string): never => refuse(400, 'invalid_change', message);

export const ABOUT_MAX = 1200;
export const MAX_SOURCE_REFS = 10;
/** Changes a day one member may make to their own page. */
export const OWN_CHANGES_PER_DAY = 100;
/** Changes a day one member may send about other people's pages. */
export const OTHERS_CHANGES_PER_DAY = 20;
/** Changes one member may have waiting about one other person's page. */
export const WAITING_PER_PERSON = 5;
const REASON_MIN = 3;
const REASON_MAX = 300;
const SOURCE_KIND_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The kind of source "I know this myself" makes, and its `checked` badge. */
export const FAMILY_STATEMENT_KIND = 'family-statement';

// ---------------------------------------------------------------------------------------------
// reading a change (pure)
// ---------------------------------------------------------------------------------------------

const present = (v: unknown) => v !== undefined && v !== null && v !== '';
const optText = (v: unknown, max: number, what: string, multiline = false): string | undefined => {
  if (!present(v)) return undefined;
  const t = asText(v, { max, multiline, noAngles: true });
  return t === null ? invalid(`${what} must be plain text of at most ${max} characters.`) : t || undefined;
};
const reason = (v: unknown): string => {
  const t = asText(v, { min: REASON_MIN, max: REASON_MAX, multiline: true, noAngles: true });
  return t === null ? refuse(400, 'reason_required', `Say in a few words why (${REASON_MIN} to ${REASON_MAX} characters).`) : t;
};

function placeIn(v: unknown, what: string): LifeItemIn['place'] | undefined {
  if (!present(v)) return undefined;
  if (isPlainObject(v)) {
    const name = asText(v.name, { min: 1, max: 160, noAngles: true });
    if (name === null) return invalid(`${what}: name the town or village.`);
    const out: { name: string; cc?: string; rg?: string } = { name };
    if (present(v.cc)) {
      if (typeof v.cc !== 'string' || !/^[A-Z]{2}$/.test(v.cc)) return invalid(`${what}: cc must be a two-letter country code.`);
      out.cc = v.cc;
      if (present(v.rg)) {
        if (typeof v.rg !== 'string' || !/^[A-Za-z0-9-]{1,12}$/.test(v.rg)) return invalid(`${what}: rg must be a region code.`);
        out.rg = v.rg;
      }
    }
    return out;
  }
  const t = asText(v, { min: 1, max: 160, noAngles: true });
  return t === null ? invalid(`${what} must be a town as plain text (at most 160 characters).`) : t;
}
const placeText = (p: LifeItemIn['place']): string => (p === undefined ? '' : typeof p === 'string' ? p : p.name);

function year(v: unknown, what: string, nowMs: number): number | undefined {
  if (!present(v)) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1000 || v > new Date(nowMs).getUTCFullYear()) return invalid(`${what} must be a year.`);
  return v;
}

function lifeItemIn(v: unknown, nowMs: number): LifeItemIn {
  if (!isPlainObject(v)) return invalid('item must be an object: {type: "home" | "event" | "work", …}.');
  if (v.type !== 'home' && v.type !== 'event' && v.type !== 'work') return invalid('item.type must be home, event or work.');
  const item: LifeItemIn = { type: v.type };
  const place = placeIn(v.place, 'item.place');
  if (place !== undefined) item.place = place;
  const text = optText(v.text, 600, 'item.text', true);
  if (text) item.text = text;
  const date = optText(v.date, 80, 'item.date');
  if (date) item.date = date;
  if (v.type === 'home') {
    const from = year(v.fromYear, 'item.fromYear', nowMs);
    const to = year(v.toYear, 'item.toYear', nowMs);
    if (from !== undefined) item.fromYear = from;
    if (to !== undefined) item.toYear = to;
    if (from !== undefined && to !== undefined && to < from) return invalid('The last year cannot be before the first.');
    if (!place) return invalid('A home needs its town or village (item.place).');
    return item;
  }
  const end = optText(v.end, 80, 'item.end');
  if (end) item.end = end;
  const title = optText(v.title, 200, 'item.title');
  if (!title) return invalid(v.type === 'work' ? 'Say what the work was (item.title).' : 'Say what it was (item.title).');
  item.title = title;
  const organization = optText(v.organization, 200, 'item.organization');
  if (organization) item.organization = organization;
  if (v.type === 'event') {
    const kind = v.kind ?? 'other';
    if (typeof kind !== 'string' || !(LIFE_EVENT_KINDS as readonly string[]).includes(kind)) return invalid(`item.kind must be one of ${LIFE_EVENT_KINDS.join(', ')}.`);
    item.kind = kind;
  }
  return item;
}

function datePlaceIn(v: unknown): DatePlace {
  if (!isPlainObject(v)) return invalid('born must be an object: {d, p, cc?, rg?}.');
  for (const k of Object.keys(v)) if (!['d', 'p', 'cc', 'rg'].includes(k)) invalid(`born has an unknown field "${k.slice(0, 20)}".`);
  const out: DatePlace = {};
  if ('d' in v) out.d = present(v.d) ? (optText(v.d, 120, 'born.d') ?? null) : null;
  if ('p' in v) out.p = present(v.p) ? (optText(v.p, 200, 'born.p') ?? null) : null;
  if (present(v.cc)) {
    if (typeof v.cc !== 'string' || !/^[A-Z]{2}$/.test(v.cc)) invalid('born.cc must be a two-letter country code.');
    if (!out.p) invalid('born.cc goes with a place (born.p).');
    out.cc = v.cc as string;
    if (present(v.rg)) {
      if (typeof v.rg !== 'string' || !/^[A-Za-z0-9-]{1,12}$/.test(v.rg)) invalid('born.rg must be a region code.');
      out.rg = v.rg as string;
    }
  }
  if (!('d' in out) && !('p' in out)) invalid('born: give d (the date) and/or p (the place).');
  return out;
}

function sourceRefs(v: unknown): SourceRef[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_SOURCE_REFS) return refuse(400, 'invalid_source', `sources must be a list of at most ${MAX_SOURCE_REFS}.`);
  const out: SourceRef[] = [];
  for (const raw of v) {
    if (!isPlainObject(raw)) return refuse(400, 'invalid_source', 'Each source must be an object with a kind.');
    const bad = (m: string): never => refuse(400, 'invalid_source', m);
    const quote = present(raw.quote) ? (asText(raw.quote, { max: 3000, multiline: true }) ?? bad('A quote can be at most 3000 characters.')) : undefined;
    switch (raw.kind) {
      case 'link': {
        const url = asHttpUrl(raw.url) ?? bad('A link must be an http(s) address.');
        const title = asText(raw.title, { min: 1, max: 300, noAngles: true }) ?? bad('Give the link a title (at most 300 characters).');
        out.push({ kind: 'link', url, title, ...(quote ? { quote } : {}) });
        break;
      }
      case 'citation': {
        const title = asText(raw.title, { min: 1, max: 300, noAngles: true }) ?? bad('Give the source a title (at most 300 characters).');
        const citation = asText(raw.citation, { min: 1, max: 2000, multiline: true, noAngles: true }) ?? bad('Say where it can be found: the book and page, the certificate, the record office reference (at most 2000 characters).');
        const ref: SourceRef = { kind: 'citation', title, citation, ...(quote ? { quote } : {}) };
        if (present(raw.sourceKind)) {
          if (typeof raw.sourceKind !== 'string' || !SOURCE_KIND_RE.test(raw.sourceKind) || raw.sourceKind === FAMILY_STATEMENT_KIND) bad('sourceKind must be a kind of source (certificate, book, census…).');
          ref.sourceKind = raw.sourceKind as string;
        }
        out.push(ref);
        break;
      }
      case 'existing': {
        if (typeof raw.n !== 'number' || !Number.isInteger(raw.n) || raw.n < 1) bad('n must be the number of a source in the record.');
        const note = present(raw.note) ? (asText(raw.note, { max: 600, multiline: true, noAngles: true }) ?? bad('A note can be at most 600 characters.')) : undefined;
        out.push({ kind: 'existing', n: raw.n as number, ...(note ? { note } : {}) });
        break;
      }
      case 'self': {
        const note = present(raw.note) ? (asText(raw.note, { max: 600, multiline: true, noAngles: true }) ?? bad('A note can be at most 600 characters.')) : undefined;
        out.push({ kind: 'self', ...(note ? { note } : {}) });
        break;
      }
      case 'upload':
      case 'picture':
        return bad('A scan or a picture as a source is not offered yet. Use a link, a written citation, a source in the record, or "I know this myself".');
      default:
        return bad('A source kind is link, citation, existing or self.');
    }
  }
  return out;
}

/** Checks the shape of a change. Throws ProfileError(400). What it points at is checked when it is planned. */
export function validateProfileChange(body: unknown, nowMs: number): ProfileChange {
  if (!isPlainObject(body) || !isPlainObject(body.op)) return invalid('Send {op: {op: "fields" | "name-add" | …, …}, sources: […]}.');
  const raw = body.op;
  const sources = sourceRefs(body.sources);
  const note = optText(body.note, 600, 'note', true);
  let op: ProfileOp;
  switch (raw.op) {
    case 'fields': {
      if (!isPlainObject(raw.fields) || !Object.keys(raw.fields).length) return invalid('fields must name at least one field.');
      const f = raw.fields;
      const fields: Extract<ProfileOp, { op: 'fields' }>['fields'] = {};
      for (const k of Object.keys(f)) {
        if (k === 'died' || k === 'buried' || k === 'living') return invalid(`"${k}" is changed by an administrator for now.`);
        if (!['name', 'sex', 'birthSurname', 'about', 'born'].includes(k)) return invalid(`"${k.slice(0, 30)}" is not a field of the page that can be changed here.`);
      }
      if ('name' in f) fields.name = asText(f.name, { min: 1, max: 200, noAngles: true }) ?? invalid('name must be 1 to 200 characters of plain text.');
      if ('sex' in f) fields.sex = f.sex === 'M' || f.sex === 'F' || f.sex === 'U' ? f.sex : invalid('sex must be M, F or U.');
      if ('birthSurname' in f) fields.birthSurname = present(f.birthSurname) ? (asText(f.birthSurname, { min: 1, max: 200, noAngles: true }) ?? invalid('birthSurname must be at most 200 characters of plain text.')) : null;
      if ('about' in f) fields.about = present(f.about) ? (asText(f.about, { min: 1, max: ABOUT_MAX, multiline: true, noAngles: true }) ?? invalid(`About is plain text of at most ${ABOUT_MAX} characters, without < or >.`)) : null;
      if ('born' in f) fields.born = datePlaceIn(f.born);
      if (!isPlainObject(raw.was)) return invalid('was must hold the values the page showed for each field changed.');
      for (const k of Object.keys(fields)) if (!(k in raw.was)) invalid(`was.${k} is missing: send the value the page showed.`);
      op = { op: 'fields', fields, was: raw.was };
      break;
    }
    case 'name-add': {
      const n = isPlainObject(raw.name) ? raw.name : invalid('name must be {kind, full, fromYear?}.');
      const kind = (PROFILE_NAME_KINDS as readonly unknown[]).includes(n.kind) ? (n.kind as ProfileNameKind) : invalid(`name.kind must be one of ${PROFILE_NAME_KINDS.join(', ')}.`);
      const full = asText(n.full, { min: 1, max: 200, noAngles: true }) ?? invalid('name.full must be 1 to 200 characters of plain text.');
      const fromYear = year(n.fromYear, 'name.fromYear', nowMs);
      op = { op: 'name-add', name: { kind, full, ...(fromYear !== undefined ? { fromYear } : {}) } };
      break;
    }
    case 'name-remove':
    case 'life-remove':
      if (!isId(raw.id) && !(typeof raw.id === 'string' && /^[A-Za-z0-9_:~.-]{1,200}$/.test(raw.id))) return invalid('id must be the id of the line to remove.');
      op = { op: raw.op, id: raw.id as string, reason: reason(raw.reason) };
      break;
    case 'life-add':
      op = { op: 'life-add', item: lifeItemIn(raw.item, nowMs) };
      break;
    case 'life-edit':
      if (typeof raw.id !== 'string' || !/^[A-Za-z0-9_:~.-]{1,200}$/.test(raw.id)) return invalid('id must be the id of the line to change.');
      if (raw.was !== undefined && !isPlainObject(raw.was)) return invalid('was must be the line as the page showed it.');
      op = { op: 'life-edit', id: raw.id, item: lifeItemIn(raw.item, nowMs), ...(isPlainObject(raw.was) ? { was: raw.was } : {}) };
      break;
    case 'portrait':
      if (typeof raw.mediaId !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(raw.mediaId)) return invalid('mediaId must be one of the pictures of the page.');
      op = { op: 'portrait', mediaId: raw.mediaId };
      break;
    default:
      return invalid('op must be fields, name-add, name-remove, life-add, life-edit, life-remove or portrait.');
  }
  return { op, sources, ...(note ? { note } : {}) };
}

/** Every place a change names: none may read like a street address (docs/spec.md, "Privacy"). */
function refuseStreetAddresses(op: ProfileOp): void {
  const places: string[] = [];
  if (op.op === 'fields' && op.fields.born?.p) places.push(op.fields.born.p);
  if ((op.op === 'life-add' || op.op === 'life-edit') && op.item.place) places.push(placeText(op.item.place));
  for (const p of places) if (looksLikeStreetAddress(p)) refuse(400, 'street_address', 'Give the town or village, not a street address. Street addresses are not kept.');
}

/** Whether a change must say how the sender knows (an administrator may apply one without). */
function needsSource(op: ProfileOp, current: CurrentFields | null): boolean {
  switch (op.op) {
    case 'fields': {
      const f = op.fields;
      const bornChanged = f.born !== undefined && current !== null && (('d' in f.born && !same(f.born.d, current.born.d)) || ('p' in f.born && !same(f.born.p, current.born.p)));
      const surnameChanged = f.birthSurname !== undefined && f.birthSurname !== null && current !== null && !same(f.birthSurname, current.birthSurname);
      return bornChanged || surnameChanged;
    }
    case 'name-add':
      return op.name.kind === 'birth' || op.name.kind === 'married' || op.name.kind === 'alias';
    case 'life-add':
    case 'life-edit':
      return op.item.type === 'home' || !!op.item.date || !!op.item.end;
    default:
      return false;
  }
}

const same = (a: unknown, b: unknown): boolean => canonical(norm(a)) === canonical(norm(b));
function norm(v: unknown): unknown {
  if (v === undefined || v === '') return null;
  if (typeof v === 'string') return v.trim() || null;
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]).filter(([, x]) => x !== null));
  return v;
}

/** A line saying what a change does, for lists (the sender's own words and values). */
export function summaryOf(op: ProfileOp): string {
  const cut = (s: string) => (s.length > 120 ? `${s.slice(0, 117)}…` : s);
  switch (op.op) {
    case 'fields': {
      const f = op.fields;
      const parts: string[] = [];
      if (f.name !== undefined) parts.push(`Name: ${f.name}`);
      if (f.birthSurname !== undefined) parts.push(f.birthSurname ? `Birth surname: ${f.birthSurname}` : 'Birth surname removed');
      if (f.sex !== undefined) parts.push(`Sex: ${f.sex}`);
      if (f.born !== undefined) parts.push(`Born: ${[f.born.d, f.born.p].filter(Boolean).join(', ') || '(removed)'}`);
      if (f.about !== undefined) parts.push(f.about ? 'About changed' : 'About removed');
      return cut(parts.join('; '));
    }
    case 'name-add':
      return cut(`Added a name (${op.name.kind}): ${op.name.full}`);
    case 'name-remove':
      return 'Removed a name';
    case 'life-add':
      return cut(op.item.type === 'home' ? `Added a home: ${placeText(op.item.place)}` : op.item.type === 'work' ? `Added work: ${op.item.title}` : `Added a life event: ${op.item.title}`);
    case 'life-edit':
      return cut(op.item.type === 'home' ? `Changed a home: ${placeText(op.item.place)}` : `Changed ${op.item.type === 'work' ? 'work' : 'a life event'}: ${op.item.title}`);
    case 'life-remove':
      return 'Removed a line of the life';
    case 'portrait':
      return 'Chose the profile picture';
  }
}

/** What `fh.suggestion.sources` keeps of the refs: titles, links and citations, as every suggestion's sources read. */
function sourceProjection(refs: SourceRef[], authorName: string): { title: string; url?: string; citation?: string; quote?: string }[] {
  return refs.map((r) => {
    if (r.kind === 'link') return { title: r.title, url: r.url, ...(r.quote ? { quote: r.quote } : {}) };
    if (r.kind === 'citation') return { title: r.title, citation: r.citation, ...(r.quote ? { quote: r.quote } : {}) };
    if (r.kind === 'existing') return { title: `Source ${r.n} of the record`, citation: `Source ${r.n}${r.note ? `: ${r.note}` : ''}` };
    return { title: `I know this myself (${authorName || 'family statement'})`, ...(r.note ? { citation: r.note } : {}) };
  });
}

// ---------------------------------------------------------------------------------------------
// what the page holds now
// ---------------------------------------------------------------------------------------------

export interface CurrentFields {
  name: string;
  sex: 'M' | 'F' | 'U';
  birthSurname: string | null;
  about: string | null;
  aboutBy: string | null;
  born: DatePlace;
  died: { d?: string; p?: string };
  buried: { p?: string; u?: string };
  marks: Record<string, { at?: string | null }>;
}

/** The fields of a person as stored now (null: no such person). */
export async function currentFields(q: Queryable, personId: string): Promise<CurrentFields | null> {
  const r = (await q.query<Row>('SELECT display_name, sex, birth_surname, about, about_by, birth_date, birth_place, birth_country, birth_region, death_date, death_place, burial_place, memorial_url, site_fields FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [personId]))[0];
  if (!r) return null;
  const s = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  const born: DatePlace = {};
  if (s(r.birth_date) !== undefined) born.d = s(r.birth_date);
  if (s(r.birth_place) !== undefined) born.p = s(r.birth_place);
  if (s(r.birth_country)) born.cc = s(r.birth_country);
  if (s(r.birth_region)) born.rg = s(r.birth_region);
  const died: { d?: string; p?: string } = {};
  if (s(r.death_date) !== undefined) died.d = s(r.death_date);
  if (s(r.death_place) !== undefined) died.p = s(r.death_place);
  const buried: { p?: string; u?: string } = {};
  if (s(r.burial_place) !== undefined) buried.p = s(r.burial_place);
  if (s(r.memorial_url) !== undefined) buried.u = s(r.memorial_url);
  return {
    name: String(r.display_name),
    sex: r.sex === 'M' || r.sex === 'F' ? r.sex : 'U',
    birthSurname: s(r.birth_surname) ?? null,
    about: s(r.about) ?? null,
    aboutBy: s(r.about_by) ?? null,
    born,
    died,
    buried,
    marks: isPlainObject(r.site_fields) ? (r.site_fields as CurrentFields['marks']) : {},
  };
}

/** The value of a field as `was` compares it. */
function fieldNow(current: CurrentFields, key: string): unknown {
  switch (key) {
    case 'born':
      return { d: current.born.d ?? null, p: current.born.p ?? null };
    case 'about':
      return current.about;
    case 'birthSurname':
      return current.birthSurname;
    case 'name':
      return current.name;
    case 'sex':
      return current.sex;
    default:
      return null;
  }
}
const wasOf = (key: string, v: unknown): unknown => (key === 'born' && isPlainObject(v) ? { d: v.d ?? null, p: v.p ?? null } : v);

interface LifeRow {
  item: LifeItem;
  /** Where the line is stored, for writing it. */
  store: 'life' | 'milestone' | 'occupation';
}

/** The lines of a life a page lists, the research's included (they are not editable). */
export async function lifeRows(q: Queryable, personId: string, viewer: { sub: string; isAdmin: boolean }): Promise<LifeRow[]> {
  const events = await q.query<Row>(
    "SELECT id, kind, date_text, year, end_year, place_text, text, origin, title, end_date_text, organization_id, import_hash, review, contributed_by, position FROM fh.event WHERE person_id = $1 AND hidden_at IS NULL AND (review = 'approved' OR contributed_by = $2 OR $3) ORDER BY year NULLS LAST, position, id",
    [personId, viewer.sub, viewer.isAdmin],
  );
  const occupations = await q.query<Row>('SELECT id, title, organization_id, place_text, from_text, from_year, to_text, to_year, note, origin FROM fh.occupation WHERE person_id = $1 AND hidden_at IS NULL ORDER BY from_year NULLS LAST, id', [personId]).catch(() => [] as Row[]);
  const cites = await q.query<{ event_id: string | null; occupation_id: string | null; source_id: string }>(
    'SELECT c.event_id, c.occupation_id, c.source_id FROM fh.citation c WHERE c.event_id IN (SELECT id FROM fh.event WHERE person_id = $1) OR c.occupation_id IN (SELECT id FROM fh.occupation WHERE person_id = $1) ORDER BY c.position',
    [personId],
  );
  const orgs = await organizationsById(q, [...events.map((e) => e.organization_id), ...occupations.map((o) => o.organization_id)]);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const sourcesOf = (pick: (c: { event_id: string | null; occupation_id: string | null }) => boolean) => cites.filter(pick).map((c) => Number(String(c.source_id).slice(1)));
  const out: LifeRow[] = [];
  for (const e of events) {
    const origin = String(e.origin);
    const sources = sourcesOf((c) => c.event_id === e.id);
    const base = { id: String(e.id), date: str(e.date_text), place: str(e.place_text), text: str(e.text), sources, fromYear: null as number | null, toYear: null as number | null, end: '', organization: '', title: '' };
    if (origin === 'lived' || ((origin === 'self' || origin === 'site') && e.kind === 'residence')) {
      const mine = origin !== 'lived';
      out.push({ store: 'life', item: { ...base, type: 'home', kind: 'residence', fromYear: num(e.year), toYear: num(e.end_year), origin: mine ? (origin as 'self' | 'site') : 'research', editable: true, ...(e.review === 'pending' ? { pending: true as const } : {}) } });
    } else if (origin === 'self' || origin === 'site') {
      out.push({ store: 'life', item: { ...base, type: 'event', kind: String(e.kind), title: str(e.text), fromYear: num(e.year), origin: origin as 'self' | 'site', editable: true, ...(e.review === 'pending' ? { pending: true as const } : {}) } });
    } else if (origin === 'milestone') {
      const site = e.import_hash === null;
      out.push({ store: 'milestone', item: { ...base, type: 'event', kind: String(e.kind), title: str(e.title), end: str(e.end_date_text), fromYear: num(e.year), toYear: num(e.end_year), organization: str(orgs.get(String(e.organization_id))?.name), origin: site ? 'site' : 'research', editable: true } });
    } else if (origin === 'timeline') {
      out.push({ store: 'life', item: { ...base, type: 'event', kind: String(e.kind), title: str(e.text), fromYear: num(e.year), origin: 'research', editable: false } });
    }
  }
  for (const o of occupations) {
    const site = o.origin === 'site';
    out.push({ store: 'occupation', item: { id: String(o.id), type: 'work', kind: 'work', title: str(o.title), date: str(o.from_text), end: str(o.to_text), fromYear: num(o.from_year), toYear: num(o.to_year), place: str(o.place_text), text: str(o.note), organization: str(orgs.get(String(o.organization_id))?.name), sources: sourcesOf((c) => c.occupation_id === o.id), origin: site ? 'site' : 'research', editable: true } });
  }
  return out;
}

/** A line as `was` compares it: only what the editor shows. */
const lineValue = (i: LifeItem): Record<string, unknown> => ({ type: i.type, kind: i.kind, title: i.title, date: i.date, end: i.end, fromYear: i.fromYear, toYear: i.toYear, place: i.place, text: i.text, organization: i.organization });

// ---------------------------------------------------------------------------------------------
// sources
// ---------------------------------------------------------------------------------------------

export interface SourceContext {
  /** The sender's person (a family statement is made once per author per day), else their account. */
  authorPersonId: string | null;
  accountId: string;
  authorName: string;
  /** ISO time of the change. */
  at: string;
  suggestionId: string | null;
}

export interface PlannedSources {
  numbers: number[];
  /** The note each citation carries (what was stated, and how the sender knows). */
  notes: Map<number, string>;
  /** No source but family statements: the fact is at most `probable`, and a replaced value is kept as a rival. */
  statementOnly: boolean;
}

const LONG_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Turns what the sender said into sources of the record, in the plan: the source with the same link
 * when there is one, an existing source by number, a new source for a written citation, and for "I
 * know this myself" the sender's family statement of the day (made the first time). New sources are
 * numbered above every other, from the site's range (above 100,000).
 */
export async function planSources(q: Queryable, plan: Plan, refs: readonly SourceRef[], ctx: SourceContext, statementText: string): Promise<PlannedSources> {
  const out: PlannedSources = { numbers: [], notes: new Map(), statementOnly: refs.length > 0 };
  let next: number | null = null;
  const nextNumber = async () => {
    if (next === null) next = Math.max(SITE_SOURCE_BASE, Number((await q.query<{ n: number | string | null }>('SELECT max(number) AS n FROM fh.source'))[0]?.n ?? 0));
    return ++next;
  };
  const add = (n: number, note?: string) => {
    if (!out.numbers.includes(n)) out.numbers.push(n);
    if (note) out.notes.set(n, out.notes.has(n) ? `${out.notes.get(n)}\n${note}` : note);
  };
  const create = async (source: Omit<Source, 'n'>, extra: Row = {}): Promise<number> => {
    const n = await nextNumber();
    const s: Source = { ...source, n } as Source;
    plan.insert(SOURCE_SPEC, sourceRow(s, () => false), { position: n, ...extra });
    plan.log({ table: 'source', rowId: sourceIdOf(n), action: 'create', before: null, after: s, suggestionId: ctx.suggestionId });
    return n;
  };
  for (const r of refs) {
    if (r.kind === 'link') {
      out.statementOnly = false;
      const same = (await q.query<{ number: number }>('SELECT number FROM fh.source WHERE url = $1 AND hidden_at IS NULL ORDER BY number LIMIT 1', [r.url]))[0];
      add(same ? Number(same.number) : await create({ title: r.title, url: r.url, kind: 'other', checked: 'suggested', from: 'profile', ...(r.quote ? { quote: r.quote } : {}) }));
    } else if (r.kind === 'citation') {
      out.statementOnly = false;
      add(await create({ title: r.title, url: '', says: r.citation, kind: r.sourceKind ?? 'other', checked: 'suggested', from: 'profile', ...(r.quote ? { quote: r.quote } : {}) }));
    } else if (r.kind === 'existing') {
      const row = (await q.query<{ number: number; kind: string | null }>('SELECT number, kind FROM fh.source WHERE number = $1 AND hidden_at IS NULL', [r.n]))[0];
      if (!row) refuse(400, 'invalid_source', `Source ${r.n} is not in the record.`);
      if (row.kind !== FAMILY_STATEMENT_KIND) out.statementOnly = false;
      add(r.n, r.note);
    } else {
      // one family statement per author per day: found again by its origin
      const day = ctx.at.slice(0, 10);
      const origin = `statement:${ctx.authorPersonId ?? `account-${ctx.accountId}`}:${day}`;
      const have = (await q.query<{ number: number }>('SELECT number FROM fh.source WHERE origin = $1 ORDER BY number LIMIT 1', [origin]))[0];
      const n = have ? Number(have.number) : await create({ title: `Family statement by ${ctx.authorName || 'a member of the family'}, ${LONG_DATE.format(new Date(ctx.at))}`, url: '', kind: FAMILY_STATEMENT_KIND, checked: 'statement', from: origin }, { access: 'private' });
      add(n, [statementText, r.note ? `How they know: ${r.note}` : ''].filter(Boolean).join('\n'));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// applying a change
// ---------------------------------------------------------------------------------------------

export interface ApplyContext extends SourceContext {
  /** Who the page is about. */
  personId: string;
  /** self: the person's own page. admin: an administrator's change to someone else's. */
  role: 'self' | 'admin';
  /** An administrator who has looked at the page as it is now applies a change made to an earlier version. */
  acceptCurrent?: boolean;
  /** Whether the change may go without a source (an administrator's). */
  sourceOptional: boolean;
}

export interface Applied {
  /** Nothing was changed: the page holds what the change asks for already. */
  noop: boolean;
  fields: string[];
  /** The source numbers cited. */
  sources: number[];
  /** Ids of rows the change made (a life line, a name). */
  made: string[];
}

const CITE_FIELD_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'person_id', 'field', 'note', 'position'] };
const CITE_EVENT_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'event_id', 'note', 'position'] };
/** Statement-only facts are never graded higher than this; nothing a page writes is graded higher (an administrator confirms in their editors). */
export const PAGE_GRADE = 'probable';

const newId = (nowMs: number, prefix: string) => `${prefix}${nowMs.toString(36)}${randomBytes(4).toString('hex')}`;

/**
 * Plans one change to one person's page in `plan`, checking it against the page as it is now
 * (`was`: 409 changed_since when it has moved on, nothing to do when it holds the change already).
 * Pure planning: no service is called. Throws ProfileError.
 */
export async function planProfileChange(q: Queryable, plan: Plan, snap: Snapshot, change: ProfileChange, ctx: ApplyContext): Promise<Applied> {
  const { op } = change;
  const id = ctx.personId;
  const nowMs = Date.parse(ctx.at);
  const current = await currentFields(q, id);
  if (!current) return refuse(404, 'unknown_person', 'That person is not in the record.');
  refuseStreetAddresses(op);
  const hidden = new Set((await q.query<{ field: string }>('SELECT field FROM fh.hidden_field WHERE person_id = $1', [id])).map((r) => r.field));
  const result: Applied = { noop: false, fields: [], sources: [], made: [] };
  const statement = summaryOf(op);
  if (!ctx.sourceOptional && !change.sources.length && needsSource(op, current)) refuse(400, 'source_required', 'Say how you know: a link, a book or record, a source in the record, or "I know this myself".');

  if (op.op === 'fields') {
    // the page as it was shown, against the page as it is
    const keys = Object.keys(op.fields) as (keyof typeof op.fields)[];
    for (const k of keys) if (k === 'about' ? hidden.has('about') : k === 'born' ? hidden.has('born') : false) refuse(400, 'invalid_change', `"${k}" is not offered for editing on this page.`);
    // born is compared on the parts the change sends (d, p): a change of the date alone does not depend on the place
    const bornParts = (['d', 'p'] as const).filter((x) => op.fields.born && x in op.fields.born);
    const pick = (v: unknown, k: string): unknown => (k === 'born' && isPlainObject(v) ? Object.fromEntries(bornParts.map((x) => [x, v[x] ?? null])) : v);
    const proposed = (k: string): unknown => (k === 'born' ? Object.fromEntries(bornParts.map((x) => [x, op.fields.born?.[x] ?? null])) : (op.fields as Record<string, unknown>)[k]);
    const moved: Record<string, unknown> = {};
    const todo = keys.filter((k) => !same(pick(fieldNow(current, k), k), proposed(k)));
    for (const k of todo) if (!ctx.acceptCurrent && !same(pick(fieldNow(current, k), k), pick(wasOf(k, op.was[k]), k))) moved[k] = fieldNow(current, k);
    if (Object.keys(moved).length) refuse(409, 'changed_since', 'This part of the page has changed since you opened it. Look at it again.', { now: moved });
    if (!todo.length) return { ...result, noop: true };
    result.fields = todo;
    const src = await planSources(q, plan, change.sources, ctx, statement);
    result.sources = src.numbers;

    // name, sex and born are fields of the person record: the record's writer marks them for the import
    const set: Record<string, unknown> = {};
    if (todo.includes('name')) set.name = op.fields.name;
    if (todo.includes('sex')) set.sex = op.fields.sex;
    if (todo.includes('born') && op.fields.born) set.born = op.fields.born;
    if (Object.keys(set).length) {
      const check = validatePatch({ op: 'set', personId: id, fields: set }, patchContext(snap));
      if (!check.ok) refuse(400, 'invalid_change', check.message);
      const { people } = await loadPeopleFull(q, [id]);
      let out;
      try {
        out = applyOps(check.ok ? check.ops : [], people, 0);
      } catch (e) {
        if (e instanceof PatchError) refuse(409, 'changed_since', e.message);
        throw e;
      }
      await planPeople(q, plan, out.people, { suggestionId: ctx.suggestionId, siteEdit: { by: ctx.accountId, at: ctx.at } });
      const before = people.get(id) as Person;
      // a value the person defines for themselves, replacing a different one, leaves the earlier one beside it
      if (src.statementOnly) {
        const rivals: [string, string, unknown, unknown][] = [];
        if (set.name !== undefined) rivals.push(['name', 'name', before.name, set.name]);
        if (op.fields.born && 'd' in op.fields.born && todo.includes('born')) rivals.push(['born.d', 'birth_date', before.born?.d, op.fields.born.d]);
        if (op.fields.born && 'p' in op.fields.born && todo.includes('born')) rivals.push(['born.p', 'birth_place', before.born?.p, op.fields.born.p]);
        for (const [, field, was, now] of rivals) {
          if (typeof was !== 'string' || !was.trim() || same(was, now)) continue;
          const fact = readFact('alternate', { subject_table: 'person', subject: id, field, value: was.slice(0, 1000), ...(typeof now === 'string' ? { preferred: now.slice(0, 1000) } : {}), note: `The record said this until ${ctx.authorName || 'a member of the family'} changed it on ${LONG_DATE.format(new Date(ctx.at))}.`, grade: 'unknown' }, { hasPerson: (p) => p === id, hasSource: () => false }, { id: newFactId(FACTS.alternate, nowMs) });
          await planFact(q, plan, fact, { origin: 'site', suggestionId: ctx.suggestionId, stored: null });
        }
      }
    }
    // the person's own row: About and the birth surname are not part of the research's record
    const row: Row = {};
    if (todo.includes('about')) {
      row.about = op.fields.about ?? null;
      row.about_by = op.fields.about ? ctx.accountId : null;
    }
    if (todo.includes('birthSurname')) row.birth_surname = op.fields.birthSurname ?? null;
    if (Object.keys(row).length) {
      const before = { about: current.about, about_by: current.aboutBy, birth_surname: current.birthSurname };
      const cols = Object.keys(row);
      plan.statement(`UPDATE fh.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((c) => row[c])], 1);
      plan.log({ table: 'person-profile', rowId: id, action: 'update', before, after: { ...before, ...row }, suggestionId: ctx.suggestionId });
    }
    // each field changed is cited by the sources given (those of its earlier value go with it)
    const cited = todo.flatMap((k) => (k === 'born' ? ['born'] : k === 'name' ? ['name'] : k === 'sex' ? ['sex'] : k === 'birthSurname' ? ['name'] : []));
    for (const field of [...new Set(cited)]) {
      if (!src.numbers.length) continue;
      const old = await q.query<Row>('SELECT id, source_id, person_id, field, note, position FROM fh.citation WHERE person_id = $1 AND field = $2', [id, field]);
      plan.diff(CITE_FIELD_SPEC, old, src.numbers.map((n, i) => ({ id: `f:${id}:${field}:${n}`, source_id: sourceIdOf(n), person_id: id, field, note: src.notes.get(n) ?? null, position: i })));
    }
    return result;
  }

  if (op.op === 'portrait') {
    const pictures = await q.query<Row>("SELECT mp.media_id, mp.is_profile_picture, m.avatar_s3_key FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE mp.person_id = $1 AND m.hidden_at IS NULL AND m.review = 'approved'", [id]);
    const chosen = pictures.find((p) => p.media_id === op.mediaId) ?? refuse(400, 'invalid_change', 'That picture is not one of the pictures of this page.');
    if (!chosen.avatar_s3_key) refuse(400, 'invalid_change', 'That picture has no portrait cut from it yet.');
    const was = pictures.filter((p) => p.is_profile_picture === true).map((p) => String(p.media_id));
    if (was.length === 1 && was[0] === op.mediaId) return { ...result, noop: true };
    plan.statement('UPDATE fh.media_person SET is_profile_picture = (media_id = $2) WHERE person_id = $1', [id, op.mediaId], pictures.length);
    plan.log({ table: 'media_person', rowId: `${op.mediaId}|${id}`, action: 'portrait', before: { portrait: was }, after: { portrait: [op.mediaId] }, suggestionId: ctx.suggestionId });
    result.fields = ['portrait'];
    return result;
  }

  if (op.op === 'name-add') {
    const src = await planSources(q, plan, change.sources, ctx, statement);
    const fact = factOrRefuse('name', { person: id, kind: op.name.kind, full: op.name.full, ...(op.name.fromYear !== undefined ? { from_year: op.name.fromYear } : {}) }, snap, id, newFactId(FACTS.name, nowMs));
    attachSources(fact, src.numbers);
    await planFact(q, plan, fact, { origin: 'site', suggestionId: ctx.suggestionId, stored: null });
    return { ...result, fields: ['names'], sources: src.numbers, made: [String(fact.row.id)] };
  }

  if (op.op === 'name-remove') {
    const row = (await q.query<Row>('SELECT id, person_id, full_text, origin, kind FROM fh.person_name WHERE id = $1', [op.id]))[0];
    if (!row || row.person_id !== id || row.kind === 'title') return refuse(404, 'not_found', 'No such name on this page.');
    if (row.origin === 'record') {
      // one of the record's own "also known as": the record loses it (marked, so the import keeps it out)
      const { people } = await loadPeopleFull(q, [id]);
      const person = structuredClone(people.get(id) as Person);
      const aka = (person.aka ?? []).filter((a) => a !== row.full_text);
      if (aka.length) person.aka = aka;
      else delete person.aka;
      await planPeople(q, plan, [person], { suggestionId: ctx.suggestionId, reason: op.reason, siteEdit: { by: ctx.accountId, at: ctx.at } });
      return { ...result, fields: ['names'] };
    }
    if (row.origin === 'import') return refuse(400, 'invalid_change', 'This name comes from the research\'s own files and cannot be removed here. Tell an administrator through Suggest a change.');
    const stored = await loadFact(q, FACTS.name, { id: op.id });
    if (!stored) return refuse(404, 'not_found', 'No such name on this page.');
    planDeleteFact(plan, FACTS.name, { id: op.id });
    plan.log({ table: FACTS.name.table, rowId: op.id, action: 'delete', before: factOut(FACTS.name, stored.row, stored.src), after: null, reason: op.reason, suggestionId: ctx.suggestionId, detail: { type: 'name' } });
    return { ...result, fields: ['names'] };
  }

  // the lines of a life
  const lines = await lifeRows(q, id, { sub: ctx.accountId, isAdmin: true });
  const line = op.op === 'life-edit' || op.op === 'life-remove' ? lines.find((l) => l.item.id === op.id) : undefined;
  if ((op.op === 'life-edit' || op.op === 'life-remove') && (!line || !line.item.editable)) return refuse(404, 'not_found', 'No such line of this life that can be changed here (what the research wrote is changed by telling an administrator).');
  if (op.op === 'life-remove') {
    const l = line as LifeRow;
    if (l.store === 'life' && l.item.origin === 'research') await planLivedWithout(q, plan, id, l.item.id, ctx, op.reason);
    else if (l.item.origin === 'research') planHideResearchLine(plan, l, ctx, op.reason);
    else if (l.store === 'life') await planLifeEvent(q, plan, { op: 'delete', id: op.id }, { suggestionId: ctx.suggestionId, reason: op.reason });
    else {
      const spec = l.store === 'milestone' ? FACTS.milestone : FACTS.occupation;
      const stored = await loadFact(q, spec, { id: op.id });
      planDeleteFact(plan, spec, { id: op.id });
      plan.log({ table: spec.table, rowId: op.id, action: 'delete', before: stored ? factOut(spec, stored.row, stored.src) : null, after: null, reason: op.reason, suggestionId: ctx.suggestionId, detail: { type: spec.type } });
    }
    return { ...result, fields: ['life'] };
  }
  const item = op.item;
  if (op.op === 'life-edit') {
    const l = line as LifeRow;
    if (l.item.type !== item.type && !(l.item.type === 'event' && item.type === 'event')) refuse(400, 'invalid_change', 'A line keeps its type: a home stays a home, work stays work.');
    if (op.was && !ctx.acceptCurrent) {
      const nowValue = lineValue(l.item);
      const moved = Object.keys(op.was).some((k) => k in nowValue && !same(nowValue[k], op.was?.[k]));
      if (moved) refuse(409, 'changed_since', 'This line has changed since you opened it. Look at it again.', { now: nowValue });
    }
  }
  const src = await planSources(q, plan, change.sources, ctx, statement);
  const place = item.place === undefined ? null : typeof item.place === 'string' ? { name: placeName(item.place), text: item.place } : { name: placeName(item.place.name), text: item.place.name, cc: item.place.cc, rg: item.place.rg };
  const placeRef = place ? { id: placeIdOf(place.name), name: place.name, cc: place.cc ?? null, rg: place.rg ?? null } : null;

  let existing = op.op === 'life-edit' ? (line as LifeRow) : null;
  // a home the research wrote: it leaves the record's homes (marked) and the edited one is a home of the site's
  if (existing && existing.store === 'life' && existing.item.origin === 'research') {
    await planLivedWithout(q, plan, id, existing.item.id, ctx, null);
    existing = null;
  }
  if (item.type === 'home' || existing?.store === 'life') {
    // homes, and the lines added from "My story", are life lines of their own (db/life-writer.ts)
    const fields: Row = {
      kind: item.type === 'home' ? 'residence' : (existing?.item.kind ?? 'other'),
      date_text: item.date ?? null,
      year: item.type === 'home' ? (item.fromYear ?? yearIn(item.date) ?? null) : yearIn(item.date),
      end_year: item.type === 'home' ? (item.toYear ?? null) : null,
      place_id: placeRef?.id ?? null,
      place_text: place?.text ?? null,
      text: item.type === 'home' ? (item.text ?? null) : (item.text ?? item.title ?? null),
    };
    let eventId: string;
    if (existing) {
      eventId = existing.item.id;
      await planLifeEvent(q, plan, { op: 'update', id: eventId, fields, place: placeRef }, { suggestionId: ctx.suggestionId });
    } else {
      eventId = newId(nowMs, ctx.role === 'self' ? 'self-' : 'site-');
      const row: Row = { ...fields, id: eventId, person_id: id, origin: ctx.role === 'self' ? 'self' : 'site', position: 5000 + (nowMs % 100000), contributed_by: ctx.accountId, contribution_id: null, review: 'approved', grade: PAGE_GRADE };
      await planLifeEvent(q, plan, { op: 'insert', row, place: placeRef }, { suggestionId: ctx.suggestionId });
      result.made.push(eventId);
    }
    const have = existing ? existing.item.sources : [];
    src.numbers.filter((n) => !have.includes(n)).forEach((n, i) => plan.insert(CITE_EVENT_SPEC, { id: `e:${eventId}:${n}`, source_id: sourceIdOf(n), event_id: eventId, note: src.notes.get(n) ?? null, position: have.length + i }));
    return { ...result, fields: ['life'], sources: src.numbers };
  }
  // a life event or work: a structured record of the site, graded no higher than probable
  const type: FactType = item.type === 'work' ? 'occupation' : 'milestone';
  const written: Record<string, unknown> =
    type === 'occupation'
      ? { person: id, title: item.title, organization: item.organization, place: place ? { place: place.text, ...(place.cc ? { cc: place.cc, ...(place.rg ? { rg: place.rg } : {}) } : {}) } : undefined, from: item.date, to: item.end, note: item.text, grade: PAGE_GRADE }
      : { person: id, kind: item.kind ?? 'other', title: item.title, date: item.date, end: item.end, place: place ? { place: place.text, ...(place.cc ? { cc: place.cc, ...(place.rg ? { rg: place.rg } : {}) } : {}) } : undefined, text: item.text, organization: item.organization, grade: PAGE_GRADE };
  const factId = existing ? existing.item.id : newFactId(FACTS[type], nowMs);
  const fact = factOrRefuse(type, Object.fromEntries(Object.entries(written).filter(([, v]) => v !== undefined)), snap, id, factId, await organizationIndex(q));
  const stored = existing ? await loadFact(q, FACTS[type], { id: factId }) : null;
  attachSources(fact, [...(stored?.src ?? []), ...src.numbers]);
  await planFact(q, plan, fact, { origin: 'site', suggestionId: ctx.suggestionId, stored, contributedBy: ctx.accountId });
  // a line of the research's structured files, once changed here, is the site's: that import leaves it alone from now on
  if (existing && existing.item.origin === 'research') plan.statement(type === 'milestone' ? 'UPDATE fh.event SET import_hash = NULL WHERE id = $1' : "UPDATE fh.occupation SET import_hash = NULL, origin = 'site' WHERE id = $1", [factId], 1);
  if (!existing) result.made.push(factId);
  return { ...result, fields: ['life'], sources: src.numbers };
}

// ---------------------------------------------------------------------------------------------
// the owner's rule 1 (25 Dec 2026): "for new information yes, for editing existing requires admin on critical pieces"
// ---------------------------------------------------------------------------------------------

/** Fields of a page whose existing value an administrator checks before a member's change to it shows. */
export const CRITICAL_FIELDS: ReadonlySet<string> = new Set(['name', 'birthSurname', 'sex', 'born.d', 'born.p', 'died', 'buried', 'living']);

/**
 * Whether a member's change to a piece of their own page waits for an administrator. A field: when it
 * is critical and has a value on record (setting an empty one is new information). A line of the life
 * or a name: when the research wrote it, or it rests on a document (any cited source that is not a
 * family statement). Everything else — About, the portrait, what the member added on their own word —
 * applies at once. (An administrator's own change, and a self-confirmed member's, are decided before this.)
 */
export function changeNeedsAdmin(piece: { field: string; hasValue: boolean } | { research: boolean; documented: boolean }): boolean {
  if ('field' in piece) return CRITICAL_FIELDS.has(piece.field) && piece.hasValue;
  return piece.research || piece.documented;
}

/** Whether any of these sources is a document (not a family statement). */
const documented = (sources: readonly number[], kindOf: (n: number) => string | undefined): boolean => sources.some((n) => kindOf(n) !== FAMILY_STATEMENT_KIND);

/** Whether a field of the page has a value on record (sex U is "not recorded"). */
function hasValue(current: CurrentFields, field: string): boolean {
  switch (field) {
    case 'name':
      return !!current.name;
    case 'birthSurname':
      return !!current.birthSurname;
    case 'sex':
      return current.sex !== 'U';
    case 'born.d':
      return !!current.born.d;
    case 'born.p':
      return !!current.born.p;
    case 'about':
      return !!current.about;
    case 'died':
      return !!(current.died.d || current.died.p);
    case 'buried':
      return !!(current.buried.p || current.buried.u);
    default:
      return false;
  }
}

/** Takes one of the research's homes out of the person's `lived` (the field is marked, so the import keeps it out). */
async function planLivedWithout(q: Queryable, plan: Plan, personId: string, eventId: string, ctx: ApplyContext, why: string | null): Promise<void> {
  const at = /:r(\d+)$/.exec(eventId);
  const { people } = await loadPeopleFull(q, [personId]);
  const person = structuredClone(people.get(personId) as Person);
  const homes = livedPlaces(person.lived);
  if (!at || Number(at[1]) >= homes.length) refuse(409, 'changed_since', 'The homes on record have changed since. Look at the page again.');
  const rest = homes.filter((_h, i) => i !== Number((at as RegExpExecArray)[1]));
  if (rest.length) person.lived = rest.join(' → ');
  else delete person.lived;
  await planPeople(q, plan, [person], { suggestionId: ctx.suggestionId, reason: why, siteEdit: { by: ctx.accountId, at: ctx.at } });
}

/** A milestone or work of the research's structured files is hidden, not deleted (that import would bring it back). */
function planHideResearchLine(plan: Plan, l: LifeRow, ctx: ApplyContext, why: string): void {
  const table = l.store === 'milestone' ? 'event' : 'occupation';
  plan.statement(`UPDATE fh.${table} SET hidden_at = $2, hidden_by = $3 WHERE id = $1`, [l.item.id, ctx.at, ctx.accountId], 1);
  plan.log({ table, rowId: l.item.id, action: 'hidden', before: lineValue(l.item), after: null, reason: why, suggestionId: ctx.suggestionId, detail: { type: l.store } });
}

function factOrRefuse(type: FactType, written: Record<string, unknown>, snap: Snapshot, personId: string, id: string, orgId?: (name: string) => string | undefined): ReadFact {
  try {
    return readFact(type, written, { hasPerson: (p) => p === personId || snap.index.pos.has(p), hasSource: (n) => snap.sourceByN.has(n), orgId }, { id });
  } catch (e) {
    if (e instanceof FactError) return refuse(400, 'invalid_change', e.message);
    throw e;
  }
}

/** The fields or lines a change touches, for "one waiting change per field and sender". */
function targetsOf(op: ProfileOp): string[] {
  switch (op.op) {
    case 'fields':
      return Object.keys(op.fields).map((k) => `field:${k}`);
    case 'name-remove':
      return [`name:${op.id}`];
    case 'life-edit':
    case 'life-remove':
      return [`life:${op.id}`];
    case 'portrait':
      return ['portrait'];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------------------------
// how a change reads for those who decide it
// ---------------------------------------------------------------------------------------------

/** A change to a page as the inbox, the administrators' queue and My suggestions show it. */
export interface ProfileChangeItem {
  id: string;
  personId: string;
  person: PersonBrief | null;
  /** What it does, in words ("Born: 3 May 1950, Leeds"). */
  summary: string;
  /** The part of the page it changes, as it is now (null: it adds something new), and as it would be (null: it removes it). */
  before: unknown;
  after: unknown;
  sources: SourceRef[];
  /** The sources as titles, links and citations (as every suggestion's `sources` read). */
  sourceLines: { title: string; url?: string; citation?: string; quote?: string }[];
  created: string;
  by: { name: string; person: PersonBrief | null; mine: boolean };
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  /** Who is expected to answer now. */
  needs: Needs;
  /** The people who may agree besides an administrator. */
  expected: PersonBrief[];
  /** Who has agreed (a critical change then waits for an administrator as well). */
  agreed: { person: PersonBrief | null; role: 'subject' | 'parent'; at: string | null }[];
  /** It changes a critical fact that has a value: an administrator decides it in the end. */
  critical: boolean;
  /** It rests only on someone's word about another person ("I know this myself"): to be verified. */
  unverified: boolean;
  note?: string;
  decidedRole?: string;
  decidedAt?: string;
}

/** The page's part a change touches, now, and as the change would leave it. */
async function beforeAfter(q: Queryable, personId: string, op: ProfileOp): Promise<{ before: unknown; after: unknown }> {
  switch (op.op) {
    case 'fields': {
      const current = await currentFields(q, personId);
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(op.fields)) {
        if (k === 'born') {
          const parts = (['d', 'p'] as const).filter((x) => op.fields.born && x in op.fields.born);
          before.born = Object.fromEntries(parts.map((x) => [x, current?.born[x] ?? null]));
          after.born = Object.fromEntries(parts.map((x) => [x, op.fields.born?.[x] ?? null]));
        } else {
          before[k] = current ? fieldNow(current, k) : null;
          after[k] = v ?? null;
        }
      }
      return { before, after };
    }
    case 'name-add':
      return { before: null, after: op.name };
    case 'name-remove': {
      const n = (await q.query<Row>('SELECT kind, full_text, from_year FROM fh.person_name WHERE id = $1', [op.id]))[0];
      return { before: n ? { kind: n.kind, full: n.full_text, fromYear: n.from_year ?? null } : null, after: null };
    }
    case 'life-add':
      return { before: null, after: op.item };
    case 'life-edit':
    case 'life-remove': {
      const line = (await lifeRows(q, personId, { sub: '', isAdmin: true })).find((l) => l.item.id === op.id);
      return { before: line ? lineValue(line.item) : null, after: op.op === 'life-edit' ? op.item : null };
    }
    case 'portrait': {
      const chosen = (await q.query<{ media_id: string }>('SELECT media_id FROM fh.media_person WHERE person_id = $1 AND is_profile_picture = true', [personId]))[0];
      return { before: chosen ? { mediaId: chosen.media_id } : null, after: { mediaId: op.mediaId } };
    }
  }
}

/** Profile suggestions (rows of fh.suggestion) as the people who decide them read them. `viewer`: the account asking. */
export async function describeProfileChanges(q: Queryable, snap: Snapshot, rows: readonly Row[], viewer?: string): Promise<ProfileChangeItem[]> {
  const out: ProfileChangeItem[] = [];
  const persons = new Map<string, string | null>();
  for (const r of rows) {
    if (r.kind !== 'profile') continue;
    const proposed = isPlainObject(r.proposed) ? r.proposed : {};
    const change = (isPlainObject(proposed.change) ? proposed.change : null) as unknown as ProfileChange | null;
    if (!change || !isPlainObject(change.op)) continue;
    const personId = String(r.person_id ?? '');
    const approvers = approversOf(r.approvals);
    const author = String(r.author_id);
    if (!persons.has(author)) persons.set(author, (await q.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [author]))[0]?.person_id ?? null);
    const authorPerson = persons.get(author) ?? null;
    const state: ProfileChangeItem['state'] = r.status === 'pending' ? 'waiting' : r.status === 'approved' ? 'applied' : r.decided_role === 'sender' || r.decided_by === r.author_id ? 'withdrawn' : 'declined';
    const { before, after } = await beforeAfter(q, personId, change.op);
    const item: ProfileChangeItem = {
      id: String(r.id),
      personId,
      person: personId ? briefById(snap, personId) : null,
      summary: String(r.summary),
      before,
      after,
      sources: Array.isArray(change.sources) ? change.sources : [],
      sourceLines: Array.isArray(r.sources) ? (r.sources as ProfileChangeItem['sourceLines']) : [],
      created: iso(r.created_at as Date) ?? '',
      by: { name: String(r.author_name ?? ''), person: authorPerson ? briefById(snap, authorPerson) : null, mine: viewer !== undefined && viewer === author },
      state,
      // own-page changes that wait (rule 1, or a self-confirmed link) have no people to ask: an administrator answers
      needs: needsNow(approvers),
      expected: approvers.map((a) => briefById(snap, a.personId)).filter((b): b is PersonBrief => b !== null),
      agreed: agreedOf(approvers, snap),
      critical: proposed.critical === true || (approvers.length === 0 && authorPerson === personId),
      unverified: proposed.unverified === true,
    };
    if (typeof r.note === 'string' && r.note) item.note = r.note;
    if (typeof r.decided_role === 'string') item.decidedRole = r.decided_role;
    if (r.decided_at) item.decidedAt = iso(r.decided_at as Date) ?? undefined;
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// the service
// ---------------------------------------------------------------------------------------------

export interface ProfileEditService {
  /** `GET /api/people/{id}/profile`. Null: no such person. */
  get(user: SessionUser, personId: string): Promise<ProfileEdit | null>;
  /**
   * `POST /api/people/{id}/profile/changes`. Applied at once (`applied: true`, with the page as it
   * is now) or stored to wait for an administrator. Throws ProfileError (and SuggestionError from
   * the store: 429 too_many_pending).
   */
  submit(user: SessionUser, personId: string, body: unknown, opts?: { via?: 'web' | 'mcp' }): Promise<{ applied: boolean; change: ChangeView; profile?: ProfileEdit; waiting?: ChangeView[] }>;
  /** `GET /api/me/approvals`: changes to the member's page (or their account-less children's) waiting for their answer. */
  approvals(user: SessionUser): Promise<{ waiting: ProfileChangeItem[]; agreed: ProfileChangeItem[]; count: number }>;
  /** How many changes wait for the member's answer (the navigation badge). */
  approvalsWaiting(user: SessionUser): Promise<number>;
  /** `POST /api/me/approvals/{id}`: the person (or a parent) agrees or turns it down (a reason, 3 to 300 characters). */
  answer(user: SessionUser, id: string, body: unknown): Promise<ProfileChangeItem>;
  /** Tells an account about a change (skipped for an account that is not active). Never throws. */
  tell(sub: string, message: ProfileMessage): Promise<void>;
}

export interface ProfileEditDeps {
  db: Db;
  tree: TreeService;
  suggestions: SuggestionService;
  docs: DocStore;
  kv: KV;
  now: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  /** Messages to the person asked to agree, and to the sender when it is decided (never failing the request). */
  notices?: NoticeService;
}

export function createProfileEditService(deps: ProfileEditDeps): ProfileEditService {
  const { db, tree, now } = deps;

  /** Who may change this page, and what happens when they do. */
  function authority(user: SessionUser, personId: string, approval?: WhoApproves | null): ProfileEdit['can'] & { role?: 'self' | 'admin' | 'other'; parent?: boolean } {
    const mine = user.personId === personId;
    // an administrator's change applies at once, to anyone (the record editor's rule); never through an assistant
    if (user.isAdmin) return { edit: true, outcome: 'at-once', role: mine ? 'self' : 'admin' };
    if (!mine) {
      // someone else's page: a member whose link an administrator confirmed proposes; the person (or a parent of an
      // account-less child, or an administrator) agrees. A parent proposing for their own account-less child agrees as they send.
      if (user.linkStatus !== 'confirmed') return { edit: false, why: 'link_unconfirmed', outcome: 'admin' };
      const parent = !!approval?.approvers.some((a) => a.role === 'parent' && a.personId === user.personId);
      return { edit: true, outcome: parent ? 'at-once' : 'admin', role: 'other', parent };
    }
    // a link the member chose themselves is not enough to rewrite a page at once: an administrator looks first
    if (user.linkStatus !== 'confirmed') return { edit: true, why: 'link_unconfirmed', outcome: 'admin', role: 'self' };
    return { edit: true, outcome: 'at-once', role: 'self' };
  }

  async function changeViews(user: SessionUser, personId: string, snap: Snapshot): Promise<ChangeView[]> {
    // a waiting change is seen by its sender, by administrators, and by the person it is about (or the parent who answers for them)
    const all = user.isAdmin || (await pagesInMyCare(user)).includes(personId);
    const rows = await db.query<Row>(
      "SELECT id, summary, proposed, sources, created_at, author_id, author_name, status, note, decided_role, decided_at, decided_by, approvals FROM fh.suggestion WHERE kind = 'profile' AND person_id = $1 AND status = 'pending' AND hidden_at IS NULL AND (author_id = $2 OR $3) ORDER BY created_at, id LIMIT 200",
      [personId, user.sub, all],
    );
    return rows.map((r) => viewOf(r, user, snap));
  }

  function viewOf(r: Row, user: SessionUser, snap?: Snapshot): ChangeView {
    const proposed = isPlainObject(r.proposed) ? r.proposed : {};
    const change = (isPlainObject(proposed.change) ? proposed.change : { op: { op: 'fields', fields: {}, was: {} }, sources: [] }) as unknown as ProfileChange;
    const state: ChangeView['state'] = r.status === 'pending' ? 'waiting' : r.status === 'approved' ? 'applied' : r.decided_role === 'sender' || r.decided_by === r.author_id ? 'withdrawn' : 'declined';
    const view: ChangeView = { id: String(r.id), summary: String(r.summary), op: change.op, sources: change.sources ?? [], created: iso(r.created_at as Date) ?? '', by: { name: String(r.author_name ?? ''), mine: r.author_id === user.sub }, state, waitingOn: [], canWithdraw: state === 'waiting' && r.author_id === user.sub };
    const approvers = approversOf(r.approvals);
    if (state === 'waiting') {
      view.needs = needsNow(approvers);
      if (snap) view.waitingOn = view.needs === 'admin' ? [] : approvers.filter((a) => !a.by).map((a) => briefById(snap, a.personId)).filter((b): b is PersonBrief => b !== null);
    }
    if (approvers.some((a) => a.by)) view.agreed = true;
    if (typeof r.note === 'string' && r.note) view.note = r.note;
    if (typeof r.decided_role === 'string') view.decidedRole = r.decided_role;
    if (r.decided_at) view.decidedAt = iso(r.decided_at as Date) ?? undefined;
    return view;
  }

  async function get(user: SessionUser, personId: string): Promise<ProfileEdit | null> {
    if (!isId(personId)) return null;
    const snap = await tree.get();
    const brief = briefById(snap, personId);
    const current = await currentFields(db, personId);
    if (!brief || !current) return null;
    const mineOrAdmin = user.personId === personId || user.isAdmin;
    const approval = mineOrAdmin ? null : await whoApproves(db, snap, personId);
    const can = authority(user, personId, approval);
    const editable = can.edit;
    const hidden = new Set((await db.query<{ field: string }>('SELECT field FROM fh.hidden_field WHERE person_id = $1', [personId])).map((r) => r.field));
    const fieldCites = await db.query<{ field: string; source_id: string }>('SELECT c.field, c.source_id FROM fh.citation c JOIN fh.source s ON s.id = c.source_id WHERE c.person_id = $1 AND c.field IS NOT NULL AND s.hidden_at IS NULL ORDER BY c.position', [personId]);
    const citesOf = (field: string) => fieldCites.filter((c) => c.field === field).map((c) => Number(c.source_id.slice(1)));
    const marked = (...keys: string[]) => {
      const at = keys.map((k) => current.marks[k]?.at).filter((x): x is string => typeof x === 'string').sort();
      return at.length ? { setOnSite: at[at.length - 1] } : {};
    };
    // what saving would do: an administrator always applies at once; a self-confirmed member always waits; else rule 1
    const fixed: Outcome | null = !can.edit || can.outcome === 'admin' ? 'admin' : user.isAdmin ? 'at-once' : null;
    const kindOf = (n: number) => snap.sourceByN.get(n)?.kind;
    const fieldOutcome = (key: string): Outcome => fixed ?? (changeNeedsAdmin({ field: key, hasValue: hasValue(current, key) }) ? 'admin' : 'at-once');
    const lineOutcome = (research: boolean, sources: number[]): Outcome => fixed ?? (changeNeedsAdmin({ research, documented: documented(sources, kindOf) }) ? 'admin' : 'at-once');
    const field = <T>(value: T, sources: number[], hiddenAs: string | null, marks: string[], key: string): Field<T> => {
      if (hiddenAs && hidden.has(hiddenAs)) return { value: null as T, sources: [], hidden: true, editable: false, onChange: 'admin' };
      return { value, sources, ...marked(...marks), editable, onChange: fieldOutcome(key) };
    };
    const names = hidden.has('aka') ? [] : (await db.query<Row>('SELECT id, kind, full_text, from_year, source_id, other_source_ids, origin FROM fh.person_name WHERE person_id = $1 ORDER BY position, id', [personId])).map((n) => ({
      id: String(n.id),
      kind: String(n.kind),
      full: String(n.full_text),
      fromYear: n.from_year === null ? null : Number(n.from_year),
      sources: [n.source_id, ...(Array.isArray(n.other_source_ids) ? n.other_source_ids : [])].filter((x): x is string => typeof x === 'string').map((x) => Number(x.slice(1))),
      origin: String(n.origin),
      // the record's own names are removed with an administrator's check; those of the research's structured files and titles are not offered
      editable: editable && n.origin !== 'import' && n.kind !== 'title',
    })).map((n) => ({ ...n, onChange: lineOutcome(n.origin === 'record' || n.origin === 'import', n.sources) }));
    const pictures = hidden.has('media')
      ? []
      : (await db.query<Row>("SELECT m.id, m.caption, m.avatar_s3_key, mp.is_profile_picture FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE mp.person_id = $1 AND m.hidden_at IS NULL AND m.review = 'approved' ORDER BY mp.person_position, m.id", [personId])).map((m) => ({
          mediaId: String(m.id),
          caption: typeof m.caption === 'string' ? m.caption : '',
          photo: typeof m.avatar_s3_key === 'string' ? mediaFileOf(m.avatar_s3_key) : null,
          chosen: m.is_profile_picture === true,
          canBePortrait: typeof m.avatar_s3_key === 'string',
          // an address the page can show as it is (photo stays as Person.photo writes it)
          url: typeof m.avatar_s3_key === 'string' ? `/api/media/file/${m.avatar_s3_key.slice(m.avatar_s3_key.lastIndexOf('/') + 1)}` : null,
        }));
    const light = snap.index.light[snap.index.pos.get(personId) as number];
    // what an administrator hid of the research's own lines stays hidden: its homes (lived) and its timeline
    const lifeHidden = (l: LifeRow) => l.store === 'life' && l.item.origin === 'research' && hidden.has(l.item.type === 'home' ? 'lived' : 'timeline');
    const shownLife = (await lifeRows(db, personId, { sub: user.sub, isAdmin: user.isAdmin })).filter((l) => !lifeHidden(l)).map((l) => ({ ...l.item, editable: l.item.editable && editable, onChange: lineOutcome(l.item.origin === 'research', l.item.sources) }));
    const numbers = new Set<number>([...fieldCites.map((c) => Number(c.source_id.slice(1))), ...names.flatMap((n) => n.sources), ...shownLife.flatMap((i) => i.sources)]);
    const sources: ProfileEdit['sources'] = {};
    for (const n of numbers) {
      const s = snap.sourceByN.get(n);
      if (s) sources[String(n)] = { n, title: s.title, ...(s.kind ? { kind: s.kind } : {}), ...(s.url ? { url: s.url } : {}), ...(s.checked ? { checked: s.checked } : {}) };
    }
    const aboutBy = current.aboutBy ? ((await db.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [current.aboutBy]))[0]?.person_id ?? null) : null;
    return {
      person: brief,
      mine: user.personId === personId,
      can: { edit: can.edit, ...(can.why ? { why: can.why } : {}), outcome: can.outcome, ...(approval ? { approval: { needs: approval.needs, by: approval.approvers.map((a) => briefById(snap, a.personId)).filter((b): b is PersonBrief => b !== null) } } : {}) },
      header: {
        name: field(current.name, citesOf('name'), null, ['name'], 'name'),
        birthSurname: field(current.birthSurname, citesOf('name'), null, [], 'birthSurname'),
        sex: field(current.sex, citesOf('sex'), null, ['sex'], 'sex'),
        names,
        portrait: hidden.has('photo') ? null : (light.photo ?? null),
        pictures,
      },
      // About is only ever the person's own words (or an administrator's)
      about: { ...field(current.about, [], 'about', [], 'about'), ...(mineOrAdmin ? {} : { editable: false }), by: aboutBy ? briefById(snap, aboutBy) : null, own: aboutBy !== null && aboutBy === personId },
      born: { ...field(current.born, citesOf('born'), 'born', ['born.d', 'born.p'], 'born.d'), ...(hidden.has('born') ? {} : { onChange: fieldOutcome('born.d') === 'admin' || fieldOutcome('born.p') === 'admin' ? ('admin' as const) : ('at-once' as const), parts: { d: fieldOutcome('born.d'), p: fieldOutcome('born.p') } }) },
      died: { ...field(current.died, citesOf('died'), 'died', ['died.d', 'died.p'], 'died'), editable: false },
      buried: { ...field(current.buried, citesOf('buried'), 'buried', ['buried.p', 'buried.u'], 'buried'), editable: false },
      life: shownLife,
      sources,
      pending: await changeViews(user, personId, snap),
    };
  }

  /**
   * Rule 1 on a member's own page: what of a change applies at once and what waits for an administrator.
   * A `fields` change that holds both is split in two, by field (the date and the place of birth apart).
   */
  async function splitByRule(personId: string, change: ProfileChange, snap: Snapshot): Promise<{ now: ProfileChange | null; later: ProfileChange | null }> {
    const kindOf = (n: number) => snap.sourceByN.get(n)?.kind;
    const whole = (admin: boolean) => (admin ? { now: null, later: change } : { now: change, later: null });
    const { op } = change;
    if (op.op === 'fields') {
      const current = await currentFields(db, personId);
      if (!current) return whole(false);
      const now: Record<string, unknown> = {};
      const later: Record<string, unknown> = {};
      const put = (target: Record<string, unknown>, key: string, value: unknown) => {
        if (key === 'born') target.born = { ...((target.born as object) ?? {}), ...(value as object) };
        else target[key] = value;
      };
      for (const [key, value] of Object.entries(op.fields)) {
        if (key !== 'born') {
          const waits = !same(fieldNow(current, key), value) && changeNeedsAdmin({ field: key, hasValue: hasValue(current, key) });
          put(waits ? later : now, key, value);
          continue;
        }
        const born = value as DatePlace;
        for (const part of ['d', 'p'] as const) {
          if (!(part in born)) continue;
          const sent: DatePlace = part === 'd' ? { d: born.d } : { p: born.p, ...(born.cc ? { cc: born.cc, ...(born.rg ? { rg: born.rg } : {}) } : {}) };
          const waits = !same(current.born[part], born[part]) && changeNeedsAdmin({ field: `born.${part}`, hasValue: hasValue(current, `born.${part}`) });
          put(waits ? later : now, 'born', sent);
        }
      }
      if (!Object.keys(later).length) return whole(false);
      if (!Object.keys(now).length) return whole(true);
      const half = (fields: Record<string, unknown>): ProfileChange => ({ ...change, op: { op: 'fields', fields: fields as Extract<ProfileOp, { op: 'fields' }>['fields'], was: op.was } });
      return { now: half(now), later: half(later) };
    }
    if (op.op === 'name-remove') {
      const row = (await db.query<Row>('SELECT origin, source_id, other_source_ids FROM fh.person_name WHERE id = $1 AND person_id = $2', [op.id, personId]))[0];
      if (!row) return whole(false);
      const sources = [row.source_id, ...(Array.isArray(row.other_source_ids) ? row.other_source_ids : [])].filter((x): x is string => typeof x === 'string').map((x) => Number(x.slice(1)));
      return whole(changeNeedsAdmin({ research: row.origin === 'record' || row.origin === 'import', documented: documented(sources, kindOf) }));
    }
    if (op.op === 'life-edit' || op.op === 'life-remove') {
      const line = (await lifeRows(db, personId, { sub: '', isAdmin: true })).find((l) => l.item.id === op.id);
      if (!line) return whole(false);
      return whole(changeNeedsAdmin({ research: line.item.origin === 'research', documented: documented(line.item.sources, kindOf) }));
    }
    // new information (a name, a line, a field that was empty), About and the portrait
    return whole(false);
  }

  // -------------------------------------------------------------------------------------------
  // someone else's page (phase 2, part A)
  // -------------------------------------------------------------------------------------------

  /** Sends one message about a change to an account, unless it is not active (disabled, waiting, unlinked). Never throws. */
  async function tell(sub: string, message: ProfileMessage): Promise<void> {
    if (!deps.notices) return;
    try {
      const account = (await db.query<{ status: string }>('SELECT status FROM fh.account WHERE id = $1', [sub]))[0];
      if (!account || account.status !== 'active') {
        deps.log?.('profile_message_skipped', { kind: message.kind, reason: account ? account.status : 'no_account' });
        return;
      }
      await deps.notices.profileMessage(sub, message);
    } catch (e) {
      deps.log?.('profile_message_failed', { kind: message.kind, reason: e instanceof Error ? e.name : 'unknown' });
    }
  }

  /** The accounts of the people who may agree and have not yet: each is told once about a change. */
  async function tellApprovers(approvers: readonly Approver[], who: string, line: string): Promise<void> {
    for (const a of approvers) {
      if (a.by) continue;
      const account = (await db.query<{ id: string }>("SELECT id FROM fh.account WHERE person_id = $1 AND status = 'active'", [a.personId]))[0];
      if (account) await tell(account.id, { kind: 'proposed', who, line });
    }
  }

  /**
   * A confirmed member's change to someone else's page. It waits for the person (or, for an account-less
   * child, a parent; else an administrator); a part that changes a critical fact that has a value waits
   * for an administrator as well, after that agreement. A parent's change to their own account-less
   * child's page counts as that parent's agreement: new information applies at once.
   */
  async function propose(user: SessionUser, personId: string, change: ProfileChange, snap: Snapshot, approval: WhoApproves, parent: boolean, nowMs: number): Promise<{ applied: boolean; change: ChangeView; profile?: ProfileEdit; waiting?: ChangeView[] }> {
    const { op } = change;
    if (op.op === 'fields' && 'about' in op.fields) return refuse(400, 'invalid_change', 'About is only ever written by the person themselves.');
    if (op.op === 'portrait') return refuse(400, 'invalid_change', 'The profile picture is chosen by the person themselves or an administrator.');
    const removal = op.op === 'name-remove' || op.op === 'life-remove';
    if (!removal && !change.sources.length) return refuse(400, 'source_required', 'Say how you know: a link, a book or record, a source in the record, or "I know this myself".');
    // "I know this myself" about someone else is allowed, and marked for the person or an administrator to verify
    const unverified = change.sources.length > 0 && change.sources.every((r) => r.kind === 'self' || (r.kind === 'existing' && snap.sourceByN.get(r.n)?.kind === FAMILY_STATEMENT_KIND));
    const waitingHere = Number((await db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND author_id = $1 AND person_id = $2", [user.sub, personId]))[0]?.n ?? 0);
    if (waitingHere >= WAITING_PER_PERSON) return refuse(429, 'too_many_pending', `You have ${WAITING_PER_PERSON} changes to this page waiting already. Wait for some to be decided.`);
    if (!(await allowToday(deps.kv, user.sub, 'profile-others', OTHERS_CHANGES_PER_DAY, nowMs))) return refuse(429, 'too_many_changes', 'That is a great many changes to other pages for one day. Carry on tomorrow.');
    const parts = await splitByRule(personId, change, snap);
    const pieces = [
      ...(parts.now ? [{ change: parts.now, critical: false }] : []),
      ...(parts.later ? [{ change: parts.later, critical: true }] : []),
    ];
    const authorName = `${user.givenName} ${user.familyName}`.trim() || (briefById(snap, user.personId as string)?.name ?? '');
    const at = new Date(nowMs).toISOString();
    const ctxFor = (suggestionId: string): ApplyContext => ({ personId, role: 'admin', authorPersonId: user.personId, accountId: user.sub, authorName, at, suggestionId, sourceOptional: false });
    // each part is checked now against the page as it is (it is checked again when it is decided)
    await db.tx(async (q) => {
      const mine = await q.query<Row>("SELECT proposed FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND author_id = $1 AND person_id = $2", [user.sub, personId]);
      for (const piece of pieces) {
        await planProfileChange(q, new Plan(), snap, piece.change, ctxFor('check'));
        const wanted = new Set(targetsOf(piece.change.op));
        for (const r of mine) {
          const other = isPlainObject(r.proposed) && isPlainObject(r.proposed.change) ? (r.proposed.change as unknown as ProfileChange) : null;
          if (other && targetsOf(other.op).some((t) => wanted.has(t))) refuse(409, 'already_pending', 'A change of yours to this part of the page is waiting already. Withdraw it first to send another.');
        }
      }
    });
    const approvers = approval.approvers.map((a) => (parent && a.personId === user.personId ? { ...a, by: user.sub, at } : a));
    let applied: ChangeView | null = null;
    const waiting: ChangeView[] = [];
    for (const piece of pieces) {
      const now = parent && !piece.critical;
      const stored = await deps.suggestions.create(
        user,
        { personId, kind: 'profile', summary: summaryOf(piece.change.op), details: piece.change.note ?? '', sources: sourceProjection(piece.change.sources, authorName) },
        {
          via: 'web',
          profile: {
            change: piece.change as unknown as Record<string, unknown>,
            approvals: approvers,
            meta: { critical: piece.critical, unverified },
            ...(now
              ? {
                  decidedRole: 'parent' as const,
                  apply: async (q: Queryable, suggestionId: string) => {
                    const plan = new Plan();
                    const out = await planProfileChange(q, plan, snap, piece.change, ctxFor(suggestionId));
                    plan.reasonForAll(`Proposed and agreed by a parent (account ${user.sub}).`);
                    await plan.applyIn(q, { actor: { accountId: user.sub, kind: 'account', label: user.sub }, nowMs });
                    return { fields: out.fields, sources: out.sources, made: out.made, noop: out.noop };
                  },
                }
              : {}),
          },
        },
      );
      const view = viewOf((await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [stored.id]))[0], user, snap);
      if (now) applied = view;
      else {
        waiting.push(view);
        // the person (or the parents) hear of it once; nobody when only an administrator answers
        if (needsNow(approvers) !== 'admin') await tellApprovers(approvers, authorName, summaryOf(piece.change.op));
      }
    }
    tree.invalidate();
    deps.log?.('profile_proposed', { op: op.op, needs: approval.needs, reason: approval.reason, parts: pieces.length, applied: !!applied, unverified });
    if (applied) return { applied: true, change: applied, profile: (await get(user, personId)) ?? undefined, ...(waiting.length ? { waiting } : {}) };
    return { applied: false, change: waiting[0], ...(waiting.length > 1 ? { waiting: waiting.slice(1) } : {}) };
  }

  /** The people whose pages wait for this member's answer: themselves, and their account-less children. */
  async function pagesInMyCare(user: SessionUser): Promise<string[]> {
    if (!user.personId || user.linkStatus !== 'confirmed') return [];
    const children = await db.query<{ child_id: string }>(
      `SELECT l.child_id FROM fh.parent_link l JOIN fh.person p ON p.id = l.child_id
        WHERE l.parent_id = $1 AND l.kind IN ('birth', 'adoptive') AND l.grade <> 'rejected' AND l.is_possible = false AND p.is_minor = true
          AND NOT EXISTS (SELECT 1 FROM fh.account a WHERE a.person_id = l.child_id)`,
      [user.personId],
    );
    return [user.personId, ...children.map((c) => c.child_id)];
  }

  /** Waiting changes this member may answer (not their own proposals): not yet agreed, and agreed and waiting for an administrator. */
  async function answerable(user: SessionUser): Promise<{ open: Row[]; agreed: Row[] }> {
    const pages = await pagesInMyCare(user);
    if (!pages.length) return { open: [], agreed: [] };
    const rows = await selectIn<Row>(db, 'SELECT * FROM fh.suggestion', 'person_id', pages, "AND kind = 'profile' AND status = 'pending' AND hidden_at IS NULL ORDER BY created_at, id");
    const mine = rows.filter((r) => r.author_id !== user.sub && approversOf(r.approvals).some((a) => a.personId === user.personId));
    return { open: mine.filter((r) => !approversOf(r.approvals).some((a) => a.by)), agreed: mine.filter((r) => approversOf(r.approvals).some((a) => a.by)) };
  }

  async function decideAsApprover(user: SessionUser, id: string, body: unknown): Promise<ProfileChangeItem> {
    if (!isPlainObject(body) || (body.decision !== 'approve' && body.decision !== 'reject')) return refuse(400, 'invalid_decision', 'decision must be "approve" or "reject".');
    const note = present(body.note) ? asText(body.note, { max: REASON_MAX, multiline: true, noAngles: true }) : null;
    if (present(body.note) && note === null) return refuse(400, 'invalid_decision', `The note can be at most ${REASON_MAX} characters of plain text.`);
    if (body.decision === 'reject' && (!note || note.length < REASON_MIN)) return refuse(400, 'reason_required', `Say in a few words why it is turned down (${REASON_MIN} to ${REASON_MAX} characters, in note). The sender is told.`);
    const row = isId(id) ? (await db.query<Row>("SELECT * FROM fh.suggestion WHERE id = $1 AND kind = 'profile' AND hidden_at IS NULL", [id]))[0] : undefined;
    const approvers = row ? approversOf(row.approvals) : [];
    const me = approvers.find((a) => a.personId === user.personId);
    // nobody answers their own proposal, and only someone it is waiting for sees it at all
    if (!row || !me || row.author_id === user.sub || !(await pagesInMyCare(user)).includes(String(row.person_id))) return refuse(404, 'not_found', 'No such change is waiting for you.');
    if (row.status !== 'pending' || approvers.some((a) => a.by)) return refuse(409, 'already_decided', 'That has already been answered.');
    const nowMs = now();
    const at = new Date(nowMs).toISOString();
    const agreed = approvers.map((a) => (a.personId === me.personId ? { ...a, by: user.sub, at } : a));
    const proposed = isPlainObject(row.proposed) ? row.proposed : {};
    const change = proposed.change as unknown as ProfileChange;
    const line = String(row.summary);
    const snap = await tree.get();
    if (body.decision === 'reject') {
      const done = await db.execute("UPDATE fh.suggestion SET status = 'rejected', decided_at = $2, decided_by = $3, decided_role = $4, note = $5, approvals = $6, updated_at = $2 WHERE id = $1 AND status = 'pending'", [id, at, user.sub, me.role, note, agreed]);
      if (!done) return refuse(409, 'already_decided', 'That has already been answered.');
      await tell(String(row.author_id), { kind: 'declined', line, reason: note as string });
    } else if (proposed.critical === true) {
      // the person agrees; a critical fact that has a value needs an administrator as well (rule 1)
      const done = await db.execute("UPDATE fh.suggestion SET approvals = $2, updated_at = $3 WHERE id = $1 AND status = 'pending'", [id, agreed, at]);
      if (!done) return refuse(409, 'already_decided', 'That has already been answered.');
    } else {
      const author = (await db.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [row.author_id]))[0]?.person_id ?? null;
      await db.tx(async (q) => {
        const locked = await q.execute("UPDATE fh.suggestion SET status = 'approved', decided_at = $2, decided_by = $3, decided_role = $4, note = $5, approvals = $6, updated_at = $2 WHERE id = $1 AND status = 'pending'", [id, at, user.sub, me.role, note, agreed]);
        if (!locked) refuse(409, 'already_decided', 'That has already been answered.');
        const plan = new Plan();
        const out = await planProfileChange(q, plan, snap, change, { personId: String(row.person_id), role: 'admin', authorPersonId: author, accountId: String(row.author_id), authorName: String(row.author_name ?? ''), at, suggestionId: id, sourceOptional: false, acceptCurrent: body.acceptCurrent === true });
        plan.reasonForAll(`Proposed by account ${String(row.author_id)}; agreed by the ${me.role === 'parent' ? 'parent' : 'person'} (account ${user.sub}).`);
        await plan.applyIn(q, { actor: { accountId: user.sub, kind: 'account', label: user.sub }, nowMs });
        await q.execute('UPDATE fh.suggestion SET proposed = $2 WHERE id = $1', [id, { ...proposed, applied: { fields: out.fields, sources: out.sources, made: out.made, noop: out.noop } }]);
      });
      tree.invalidate();
      await tell(String(row.author_id), { kind: 'approved', line });
    }
    deps.log?.('profile_answered', { decision: body.decision, role: me.role, critical: proposed.critical === true });
    const fresh = (await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [id]))[0];
    return (await describeProfileChanges(db, await tree.get(), [fresh], user.sub))[0];
  }

  /** "Kit changed their own page": one notice a day per member, for the administrators (nothing is emailed). */
  async function noticeApplied(user: SessionUser, personId: string): Promise<void> {
    const at = new Date(now()).toISOString();
    const id = `profile-applied-${user.sub}-${at.slice(0, 10)}`;
    try {
      await deps.docs.put('admin-notice', id, { id, at, type: 'profile-applied', accountId: user.sub, personId });
    } catch (e) {
      deps.log?.('profile_notice_failed', { reason: e instanceof Error ? e.name : 'unknown' });
    }
  }

  return {
    get,
    tell,
    async approvals(user) {
      const { open, agreed } = await answerable(user);
      const snap = await tree.get();
      const waiting = await describeProfileChanges(db, snap, open, user.sub);
      return { waiting, agreed: await describeProfileChanges(db, snap, agreed, user.sub), count: waiting.length };
    },
    async approvalsWaiting(user) {
      return (await answerable(user)).open.length;
    },
    answer: decideAsApprover,

    async submit(user, personId, body, opts) {
      if (!isId(personId)) return refuse(404, 'unknown_person', 'That person is not in the record.');
      if (!user.personId || user.settled === false) return refuse(403, 'identity_required', 'Settle who you are in the tree first.');
      const nowMs = now();
      const change = validateProfileChange(body, nowMs);
      const snap = await tree.get();
      if (!snap.index.pos.has(personId)) return refuse(404, 'unknown_person', 'That person is not in the record.');
      const approval = user.personId !== personId && !user.isAdmin ? await whoApproves(db, snap, personId) : null;
      const can = authority(user, personId, approval);
      if (can.why === 'link_unconfirmed' && user.personId !== personId) return refuse(403, 'link_unconfirmed', 'Your place in the tree has not been confirmed by an administrator yet, so you cannot suggest changes to other pages for now.');
      if (!can.edit || !can.role) return refuse(403, 'not_own_page', 'This page cannot be changed by you. To correct it, use "Suggest a change".');
      if (can.role === 'other' && approval) return propose(user, personId, change, snap, approval, can.parent === true, nowMs);
      // nothing sent through an assistant applies at once (no assistant can send one in this phase)
      const mayApply = can.outcome === 'at-once' && (opts?.via ?? 'web') === 'web';
      // a member's own page: new information applies at once, a change to a critical piece waits (rule 1)
      const parts = mayApply && !user.isAdmin ? await splitByRule(personId, change, snap) : mayApply ? { now: change, later: null } : { now: null, later: change };
      if (parts.now && can.role === 'self' && !user.isAdmin && !(await allowToday(deps.kv, user.sub, 'profile-own', OWN_CHANGES_PER_DAY, nowMs))) {
        return refuse(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
      }
      const authorName = `${user.givenName} ${user.familyName}`.trim() || (briefById(snap, user.personId)?.name ?? '');
      const at = new Date(nowMs).toISOString();
      const ctxFor = (suggestionId: string): ApplyContext => ({ personId, role: can.role as 'self' | 'admin', authorPersonId: user.personId, accountId: user.sub, authorName, at, suggestionId, sourceOptional: user.isAdmin });
      const later = parts.later;
      if (later) {
        // what waits is checked now against the page as it is (it is checked again when it is decided)
        await db.tx(async (q) => {
          const dry = new Plan();
          await planProfileChange(q, dry, snap, later, ctxFor('check'));
          const mine = await q.query<Row>("SELECT proposed FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND author_id = $1 AND person_id = $2", [user.sub, personId]);
          const wanted = new Set(targetsOf(later.op));
          for (const r of mine) {
            const other = isPlainObject(r.proposed) && isPlainObject(r.proposed.change) ? (r.proposed.change as unknown as ProfileChange) : null;
            if (other && targetsOf(other.op).some((t) => wanted.has(t))) refuse(409, 'already_pending', 'A change of yours to this part of the page is waiting already. Withdraw it first to send another.');
          }
        });
      }
      const store = async (c: ProfileChange, apply: boolean): Promise<ChangeView> => {
        const stored = await deps.suggestions.create(
          user,
          { personId, kind: 'profile', summary: summaryOf(c.op), details: c.note ?? '', sources: sourceProjection(c.sources, authorName) },
          {
            via: opts?.via ?? 'web',
            profile: {
              change: c as unknown as Record<string, unknown>,
              ...(apply
                ? {
                    decidedRole: can.role as 'self' | 'admin',
                    apply: async (q, suggestionId) => {
                      const plan = new Plan();
                      const applied = await planProfileChange(q, plan, snap, c, ctxFor(suggestionId));
                      const actor: Actor = { accountId: user.sub, kind: 'account', label: user.sub };
                      await plan.applyIn(q, { actor, nowMs });
                      return { fields: applied.fields, sources: applied.sources, made: applied.made, noop: applied.noop };
                    },
                  }
                : {}),
            },
          },
        );
        return viewOf((await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [stored.id]))[0], user);
      };
      const applied = parts.now ? await store(parts.now, true) : null;
      const waiting = later ? await store(later, false) : null;
      tree.invalidate();
      if (applied && can.role === 'self' && !user.isAdmin) await noticeApplied(user, personId);
      deps.log?.('profile_change', { op: change.op.op, applied: !!applied, waits: !!waiting, role: can.role, sources: change.sources.length });
      if (!applied) return { applied: false, change: waiting as ChangeView };
      return { applied: true, change: applied, profile: (await get(user, personId)) ?? undefined, ...(waiting ? { waiting: [waiting] } : {}) };
    },
  };
}
