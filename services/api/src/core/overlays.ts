/**
 * Overlays: what an approved suggestion changes on top of the data snapshot.
 *
 * `validatePatch` is the single gate. It runs when an admin approves (bad patch → 400) and again
 * every time the snapshot is loaded (an overlay that no longer fits, e.g. its person was removed by
 * a rebuild, is skipped rather than breaking the site). It returns a cleaned copy: unknown fields
 * are refused, text is stripped of markup, ids and source numbers must exist, URLs must be http(s).
 *
 * There is no restriction by age or by being alive (docs/spec.md, "Living people and children"):
 * the flags `living` and `minor` are ordinary fields that only label a person. What keeps the record
 * safe is the same for everyone: research scope on submission, and an admin's decision on each patch.
 */
import type { Snapshot } from './snapshot';
import type { Overlay, PatchOp, Person, Source } from './types';
import { asHttpUrl, asText, isPlainObject, neutralizeAngles } from './validate';
import { placeWritten } from './washington';
import { LONG_SOURCE, longSource } from './web-files';

export const MAX_PATCH_OPS = 20;

export interface PatchContext {
  hasPerson(id: string): boolean;
  hasSource(n: number): boolean;
  /** True when `id` is a descendant of `ancestorId` (used to refuse parent loops). Optional. */
  isDescendant?(ancestorId: string, id: string): boolean;
}

/** What a patch may refer to, given the current snapshot. */
export function patchContext(snap: Snapshot): PatchContext {
  const idx = snap.index;
  return {
    hasPerson: (id) => idx.pos.has(id),
    hasSource: (n) => snap.sourceByN.has(n),
    isDescendant: (ancestorId, id) => {
      const a = idx.pos.get(ancestorId);
      const d = idx.pos.get(id);
      if (a === undefined || d === undefined) return false;
      const seen = new Set<number>([a]);
      const queue = [a];
      while (queue.length) {
        for (const c of idx.children[queue.pop()!]) {
          if (c === d) return true;
          if (!seen.has(c)) {
            seen.add(c);
            queue.push(c);
          }
        }
      }
      return false;
    },
  };
}

export type PatchCheck = { ok: true; ops: PatchOp[] } | { ok: false; message: string };

const NEW_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const STATUSES = ['confirmed', 'probable', 'lead', 'rejected', 'unknown'];

/** Event fields a `set` merges key by key instead of replacing (so `born.d` alone keeps `born.p`). */
const MERGED_FIELDS = new Set(['born', 'died', 'buried']);
/** What tools/places.js derives from `born.p` and the date (docs/spec.md, "Birthplaces and the map"). */
const BIRTHPLACE_DERIVED = ['cc', 'rg', 'then', 'q'] as const;

class Bad extends Error {}
const bad = (message: string): never => {
  throw new Bad(message);
};

function plain(v: unknown, max: number, what: string, multiline = false): string {
  const s = asText(v, { max, multiline });
  if (s === null) bad(`${what} must be text of at most ${max} characters.`);
  return neutralizeAngles(s as string);
}

/** Keeps <b>, <i>, <em>; everything else that could be markup is escaped. */
export function sanitizeBioHtml(s: string): string {
  return s.replace(/<\/?(b|i|em)>|[<>]|&(?!(?:[a-z]{2,8}|#\d{1,6}|#x[0-9a-f]{1,5});)/gi, (m: string, tag?: string) => {
    if (tag) return m.toLowerCase();
    if (m === '<') return '&lt;';
    if (m === '>') return '&gt;';
    return '&amp;';
  });
}

function idList(v: unknown, max: number, what: string, self: string | null, ctx: PatchContext): string[] {
  if (!Array.isArray(v) || v.length > max) bad(`${what} must be a list of at most ${max} people.`);
  const out: string[] = [];
  for (const id of v as unknown[]) {
    if (typeof id !== 'string' || !ctx.hasPerson(id)) bad(`${what} names someone who is not in the record.`);
    if (id === self) bad(`${what} cannot include the person themselves.`);
    if (!out.includes(id as string)) out.push(id as string);
  }
  return out;
}

function sourceNumbers(v: unknown, max: number, what: string, ctx: PatchContext): number[] {
  if (!Array.isArray(v) || v.length > max) bad(`${what} must be a list of at most ${max} source numbers.`);
  const out: number[] = [];
  for (const n of v as unknown[]) {
    if (typeof n !== 'number' || !Number.isInteger(n) || !ctx.hasSource(n)) bad(`${what} cites a source number that does not exist.`);
    if (!out.includes(n as number)) out.push(n as number);
  }
  return out;
}

function flag(v: unknown, what: string): 1 {
  if (v !== 1 && v !== true) bad(`${what} must be 1 (or null to remove it).`);
  return 1;
}

/**
 * `clears`: a part sent as null or '' is kept as null, which removes that part of what is on record
 * (`{born: {p: null}}` takes the place away and keeps the date). For a new person it is simply left out.
 */
function event(v: unknown, what: string, clears = false, placed = false): { d?: string | null; p?: string | null; cc?: string; rg?: string } {
  if (!isPlainObject(v)) bad(`${what} must be an object with d (date) and/or p (place).`);
  const o = v as Record<string, unknown>;
  // the birthplace may come with the modern country and region the place control found for it
  for (const k of Object.keys(o)) if (k !== 'd' && k !== 'p' && !(placed && (k === 'cc' || k === 'rg'))) bad(`${what} has an unknown field.`);
  const out: { d?: string | null; p?: string | null; cc?: string; rg?: string } = {};
  if (placed && o.cc != null && o.cc !== '') {
    if (typeof o.cc !== 'string' || !/^[A-Z]{2}$/.test(o.cc)) bad(`${what} cc must be a two-letter country code.`);
    if (o.p == null || o.p === '') bad(`${what} cc goes with a place (p).`);
    out.cc = o.cc as string;
    if (o.rg != null && o.rg !== '') {
      if (typeof o.rg !== 'string' || !/^[A-Za-z0-9-]{1,12}$/.test(o.rg)) bad(`${what} rg must be a region code.`);
      out.rg = o.rg as string;
    }
  } else if (placed && o.rg != null && o.rg !== '') bad(`${what} rg goes with cc.`);
  if (o.d != null && o.d !== '') out.d = plain(o.d, 120, `${what} date`);
  else if (clears && 'd' in o) out.d = null;
  if (o.p != null && o.p !== '') out.p = plain(o.p, 200, `${what} place`);
  else if (clears && 'p' in o) out.p = null;
  if (out.p) out.p = placeWritten(out.p, out.cc, out.rg);
  return out;
}

/** One of born / died / buried after a change: the parts set to null are gone; undefined when nothing is left. */
export function mergedPart(before: unknown, change: Record<string, unknown>): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...(isPlainObject(before) ? before : {}), ...change };
  for (const k of Object.keys(next)) if (next[k] === null) delete next[k];
  return Object.keys(next).length ? next : undefined;
}

/** Cleans one person field. `self` is the person's id (null while it is being created). */
function cleanField(key: string, v: unknown, self: string | null, ctx: PatchContext): unknown {
  switch (key) {
    case 'name': {
      const s = asText(v, { min: 1, max: 200, noAngles: true });
      if (s === null) bad('name must be 1 to 200 characters of plain text.');
      return s;
    }
    case 'sex':
      if (v !== 'M' && v !== 'F' && v !== 'U') bad('sex must be M, F or U.');
      return v;
    case 'side':
      if (v !== 'p' && v !== 'm' && v !== 'r') bad('side must be p, m or r.');
      return v;
    case 'status':
      if (typeof v !== 'string' || !STATUSES.includes(v)) bad(`status must be one of ${STATUSES.join(', ')}.`);
      return v;
    case 'group':
      if (typeof v !== 'string' || !SLUG_RE.test(v)) bad('group must be a branch id.');
      return v;
    case 'years':
    case 'rel':
    case 'relVia':
      return plain(v, 200, key);
    case 'lived':
      return placeWritten(plain(v, 200, key));
    case 'gen':
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 80) bad('gen must be a whole number from 0 to 80.');
      return v;
    case 'possible':
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1000) bad('possible must be a whole number.');
      return v;
    case 'living':
    case 'minor':
    case 'isNew':
      return flag(v, key);
    case 'born':
      return event(v, key, self !== null, true);
    case 'died':
      return event(v, key, self !== null);
    case 'buried': {
      if (!isPlainObject(v)) bad('buried must be an object with p (place) and/or u (link).');
      const o = v as Record<string, unknown>;
      for (const k of Object.keys(o)) if (k !== 'p' && k !== 'u') bad('buried has an unknown field.');
      const out: { p?: string | null; u?: string | null } = {};
      if (o.p != null && o.p !== '') out.p = placeWritten(plain(o.p, 200, 'buried place'));
      else if (self !== null && 'p' in o) out.p = null;
      if (o.u != null && o.u !== '') {
        const u = asHttpUrl(o.u);
        if (!u) bad('buried link must be an http(s) address.');
        out.u = u as string;
      } else if (self !== null && 'u' in o) out.u = null;
      return out;
    }
    case 'aka': {
      if (!Array.isArray(v) || v.length > 20) bad('aka must be a list of at most 20 names.');
      return (v as unknown[]).map((a) => {
        const s = asText(a, { min: 1, max: 200, noAngles: true });
        if (s === null) bad('aka names must be 1 to 200 characters of plain text.');
        return s as string;
      });
    }
    case 'parents': {
      const ids = idList(v, 2, 'parents', self, ctx);
      if (self && ctx.isDescendant) for (const id of ids) if (ctx.isDescendant(self, id)) bad('A descendant cannot be made a parent.');
      return ids;
    }
    case 'leadParents':
      return idList(v, 6, 'leadParents', self, ctx);
    case 'adoptive':
      return idList(v, 4, 'adoptive', self, ctx);
    case 'spouses': {
      if (!Array.isArray(v) || v.length > 10) bad('spouses must be a list of at most 10 entries.');
      const out: { id: string; m?: string }[] = [];
      for (const s of v as unknown[]) {
        if (!isPlainObject(s)) bad('each spouse must be an object with an id.');
        const o = s as Record<string, unknown>;
        for (const k of Object.keys(o)) if (k !== 'id' && k !== 'm') bad('a spouse entry has an unknown field.');
        if (typeof o.id !== 'string' || !ctx.hasPerson(o.id)) bad('spouses names someone who is not in the record.');
        if (o.id === self) bad('spouses cannot include the person themselves.');
        if (out.some((x) => x.id === o.id)) continue;
        const entry: { id: string; m?: string } = { id: o.id as string };
        if (o.m != null && o.m !== '') entry.m = plain(o.m, 200, 'marriage');
        out.push(entry);
      }
      return out;
    }
    case 'src':
      return sourceNumbers(v, 300, 'src', ctx);
    case 'evidence':
    case 'summary':
    case 'wall':
    case 'changes':
      return plain(v, 6000, key, true);
    case 'bio': {
      // as many paragraphs as a life story of the longest kind can give (core/narrative.ts)
      if (!Array.isArray(v) || v.length > 1000) bad('bio must be a list of at most 1000 paragraphs.');
      return (v as unknown[]).map((para) => {
        const s = asText(para, { min: 1, max: 24000 });
        if (s === null) bad('bio paragraphs must be text of at most 24000 characters.');
        return sanitizeBioHtml(s as string);
      });
    }
    case 'timeline': {
      if (!Array.isArray(v) || v.length > 200) bad('timeline must be a list of at most 200 entries.');
      return (v as unknown[]).map((e) => {
        if (!isPlainObject(e)) bad('each timeline entry must be an object with d, t and s.');
        const o = e as Record<string, unknown>;
        for (const k of Object.keys(o)) if (k !== 'd' && k !== 't' && k !== 's') bad('a timeline entry has an unknown field.');
        return {
          d: plain(o.d ?? '', 80, 'timeline date'),
          t: plain(o.t, 2000, 'timeline text'),
          s: o.s == null ? [] : sourceNumbers(o.s, 50, 'timeline sources', ctx),
        };
      });
    }
    default:
      return bad(`"${key.slice(0, 40)}" is not a field a suggestion can change.`);
  }
}

const REQUIRED_LISTS = new Set(['parents', 'spouses', 'src']);

function cleanSet(op: Record<string, unknown>, ctx: PatchContext): PatchOp {
  const personId = op.personId;
  if (typeof personId !== 'string' || !ctx.hasPerson(personId)) bad('set: that person is not in the record.');
  if (!isPlainObject(op.fields)) bad('set: fields must be an object.');
  const input = op.fields as Record<string, unknown>;
  const keys = Object.keys(input);
  if (!keys.length || keys.length > 30) bad('set: give between 1 and 30 fields.');
  const fields: Record<string, unknown> = {};
  for (const k of keys) {
    if (k === 'id' || k === 'overlay' || k === 'photo' || k === 'media') bad(`set: "${k}" cannot be changed by a suggestion.`);
    const v = input[k];
    if (v === null) {
      if (k === 'name') bad('set: name cannot be removed.');
      cleanField(k, sampleFor(k), personId as string, ctx); // refuses unknown keys
      fields[k] = REQUIRED_LISTS.has(k) ? [] : null;
    } else {
      fields[k] = cleanField(k, v, personId as string, ctx);
    }
  }
  return { op: 'set', personId: personId as string, fields };
}

/** A valid stand-in value so `cleanField` can vet a key whose value is null. */
function sampleFor(key: string): unknown {
  switch (key) {
    case 'name':
    case 'years':
    case 'rel':
    case 'lived':
    case 'relVia':
    case 'evidence':
    case 'summary':
    case 'wall':
    case 'changes':
      return 'x';
    case 'sex':
      return 'U';
    case 'side':
      return 'r';
    case 'status':
      return 'unknown';
    case 'group':
      return 'x';
    case 'gen':
    case 'possible':
      return 0;
    case 'living':
    case 'minor':
    case 'isNew':
      return 1;
    case 'born':
    case 'died':
    case 'buried':
      return {};
    default:
      return [];
  }
}

function cleanAddPerson(op: Record<string, unknown>, ctx: PatchContext): PatchOp {
  if (!isPlainObject(op.person)) bad('addPerson: person must be an object.');
  const input = op.person as Record<string, unknown>;
  const id = input.id;
  if (typeof id !== 'string' || !NEW_ID_RE.test(id)) bad('addPerson: id must be lower-case letters, digits and hyphens (at most 64).');
  if (ctx.hasPerson(id as string)) bad('addPerson: someone with that id is already in the record.');
  if (Object.keys(input).length > 40) bad('addPerson: too many fields.');
  const person: Record<string, unknown> = { id };
  for (const [k, v] of Object.entries(input)) {
    if (k === 'id' || v === null || v === undefined) continue;
    if (k === 'overlay' || k === 'photo' || k === 'media') bad(`addPerson: "${k}" cannot be set by a suggestion.`);
    person[k] = cleanField(k, v, id as string, ctx);
  }
  if (typeof person.name !== 'string') bad('addPerson: a name is required.');
  person.parents ??= [];
  person.spouses ??= [];
  person.src ??= [];
  return { op: 'addPerson', person: person as Record<string, unknown> & { id: string; name: string } };
}

function cleanAddSource(op: Record<string, unknown>, ctx: PatchContext): PatchOp {
  if (!isPlainObject(op.source)) bad('addSource: source must be an object.');
  const input = op.source as Record<string, unknown>;
  const source: Record<string, unknown> & { title: string } = { title: '' };
  for (const [k, v] of Object.entries(input)) {
    if (v === null || v === undefined || v === '') continue;
    switch (k) {
      case 'title': {
        const t = asText(v, { min: 1, max: 300 });
        if (t === null) bad('addSource: title must be 1 to 300 characters.');
        source.title = neutralizeAngles(t as string);
        break;
      }
      case 'says':
      case 'quote':
      case 'citation':
        source[k] = plain(v, 3000, `source ${k}`, true);
        break;
      case 'url': {
        if (longSource(v)) bad(`addSource: ${LONG_SOURCE}`);
        const u = asHttpUrl(v);
        if (!u) bad('addSource: url must be an http(s) address.');
        source.url = u;
        break;
      }
      case 'kind':
        if (typeof v !== 'string' || !SLUG_RE.test(v)) bad('addSource: kind must be a source kind id.');
        source.kind = v;
        break;
      default:
        bad(`addSource: "${k.slice(0, 40)}" is not a source field.`);
    }
  }
  if (!source.title) bad('addSource: a title is required.');
  if (!source.url && !source.citation) bad('addSource: a url or a citation is required.');
  const personIds = op.personIds == null ? [] : idList(op.personIds, 50, 'addSource: personIds', null, ctx);
  return { op: 'addSource', source, personIds };
}

function cleanNote(op: Record<string, unknown>, ctx: PatchContext): PatchOp {
  if (typeof op.personId !== 'string' || !ctx.hasPerson(op.personId)) bad('note: that person is not in the record.');
  const text = asText(op.text, { min: 1, max: 2000, multiline: true });
  if (text === null) bad('note: text must be 1 to 2000 characters.');
  return { op: 'note', personId: op.personId as string, text: neutralizeAngles(text as string) };
}

/**
 * Checks and cleans a patch (one op or a list). Later ops may refer to people an earlier
 * `addPerson` in the same patch creates.
 */
export function validatePatch(patch: unknown, ctx: PatchContext): PatchCheck {
  const list = Array.isArray(patch) ? patch : [patch];
  if (!list.length || list.length > MAX_PATCH_OPS) return { ok: false, message: `A patch has between 1 and ${MAX_PATCH_OPS} operations.` };
  const added = new Set<string>();
  const local: PatchContext = {
    hasPerson: (id) => added.has(id) || ctx.hasPerson(id),
    hasSource: (n) => ctx.hasSource(n),
    isDescendant: ctx.isDescendant ? (a, d) => !added.has(a) && !added.has(d) && ctx.isDescendant!(a, d) : undefined,
  };
  const ops: PatchOp[] = [];
  try {
    for (const raw of list) {
      if (!isPlainObject(raw)) bad('Each operation must be an object with an "op".');
      const op = raw as Record<string, unknown>;
      switch (op.op) {
        case 'set':
          ops.push(cleanSet(op, local));
          break;
        case 'addPerson': {
          const cleaned = cleanAddPerson(op, local) as Extract<PatchOp, { op: 'addPerson' }>;
          added.add(cleaned.person.id);
          ops.push(cleaned);
          break;
        }
        case 'addSource':
          ops.push(cleanAddSource(op, local));
          break;
        case 'note':
          ops.push(cleanNote(op, local));
          break;
        default:
          bad('op must be one of set, addPerson, addSource, note.');
      }
    }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, message: e.message };
    throw e;
  }
  return { ok: true, ops };
}

// ---------------------------------------------------------------------------------------------
// applying
// ---------------------------------------------------------------------------------------------

export interface OverlayResult {
  people: Person[];
  sources: Source[];
  /** Overlays that were applied. */
  applied: number;
  /** Overlays that no longer fit the snapshot and were left out. */
  skipped: { id: string; reason: string }[];
}

/**
 * Applies approved overlays, oldest first, on top of the snapshot. Never mutates its input:
 * records are copied the first time they are touched. Every touched person gets `overlay: true`.
 */
export function applyOverlays(base: { people: Person[]; sources: Source[] }, overlays: Overlay[]): OverlayResult {
  if (!overlays.length) return { people: base.people, sources: base.sources, applied: 0, skipped: [] };

  const people = base.people.slice();
  const sources = base.sources.slice();
  const at = new Map<string, number>();
  for (let i = 0; i < people.length; i++) at.set(people[i].id, i);
  const sourceNs = new Set<number>();
  let maxN = 0;
  for (const s of sources) {
    sourceNs.add(s.n);
    if (s.n > maxN) maxN = s.n;
  }
  const copied = new Set<number>();

  const touch = (id: string): Person => {
    const i = at.get(id)!;
    if (!copied.has(i)) {
      people[i] = { ...people[i] };
      copied.add(i);
    }
    people[i].overlay = true;
    return people[i];
  };
  const ctx: PatchContext = {
    hasPerson: (id) => at.has(id),
    hasSource: (n) => sourceNs.has(n),
  };
  const linkSpouses = (id: string, spouses: { id: string }[]) => {
    for (const s of spouses) {
      const j = at.get(s.id);
      if (j === undefined) continue;
      if (!Array.isArray(people[j].spouses) || !people[j].spouses.some((x) => x.id === id)) {
        const other = touch(s.id);
        other.spouses = [...(Array.isArray(other.spouses) ? other.spouses : []), { id }];
      }
    }
  };

  const ordered = overlays
    .slice()
    .sort((a, b) => (a.approvedAt < b.approvedAt ? -1 : a.approvedAt > b.approvedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const skipped: { id: string; reason: string }[] = [];
  let applied = 0;

  for (const overlay of ordered) {
    const check = validatePatch(overlay.patch, ctx);
    if (!check.ok) {
      skipped.push({ id: overlay.id, reason: check.message });
      continue;
    }
    for (const op of check.ops) {
      if (op.op === 'set') {
        const p = touch(op.personId) as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(op.fields)) {
          if (v === null) delete p[k];
          else if (MERGED_FIELDS.has(k) && isPlainObject(v)) {
            // born / died / buried are changed part by part: setting the date keeps the place, and a part set to null goes.
            const before = (isPlainObject(p[k]) ? p[k] : {}) as Record<string, unknown>;
            const next = mergedPart(before, v);
            // The build's normalised birthplace describes the old place text; a new place is
            // unplaced until the next data build works it out again.
            if (next && k === 'born' && 'p' in v && v.p !== before.p) for (const x of BIRTHPLACE_DERIVED) if (!(x in v)) delete next[x];
            if (next && Object.keys(next).length) p[k] = next;
            else delete p[k];
          } else p[k] = v;
        }
        if (Array.isArray(op.fields.spouses)) linkSpouses(op.personId, op.fields.spouses as { id: string }[]);
      } else if (op.op === 'addPerson') {
        const person = { ...op.person, overlay: true } as unknown as Person;
        at.set(person.id, people.length);
        copied.add(people.length);
        people.push(person);
        linkSpouses(person.id, person.spouses);
      } else if (op.op === 'addSource') {
        const n = ++maxN;
        sourceNs.add(n);
        const { citation, ...rest } = op.source as Record<string, unknown> & { title: string };
        const source: Source = { kind: 'other', checked: 'suggested', from: 'suggestion', url: '', ...rest, n, overlay: true };
        if (typeof citation === 'string' && citation) source.says = source.says ? `${source.says}\n${citation}` : citation;
        sources.push(source);
        for (const id of op.personIds) {
          const p = touch(id);
          p.src = [...(Array.isArray(p.src) ? p.src : []), n];
        }
      } else {
        const p = touch(op.personId);
        p.changes = p.changes ? `${p.changes}\n${op.text}` : op.text;
      }
    }
    applied++;
  }
  return { people, sources, applied, skipped };
}
