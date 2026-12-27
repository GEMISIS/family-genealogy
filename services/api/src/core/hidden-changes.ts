/**
 * What a stored change says about things an administrator has since hidden or removed for good.
 *
 * A change to a page is kept with the values it changed (`fh.suggestion.proposed`: what was sent, and
 * `applied.shown`, the page before and after), so it is a second copy of whatever it touched. `touchesOf` says
 * which things those are. Every list a member reads goes through `shownChanges`, which leaves out what is hidden;
 * removing something for good (core/removed.ts) blanks the same rows by the same rule.
 *
 * The keys: `person:<id>`, `field:<person>/<field>` (core/admin.ts PERSON_FIELDS), `line:<id>` (a line of a life
 * or work), `media:<id>`, `journey:<id>`, `service:<id>`.
 */
import { PARENT_FIELDS, alternateField, hiddenFields, hides, parentField } from '../db/hidden';
import { selectIn } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import type { ProfileChange, ProfileOp } from './profile-changes';
import { newPersonIn, summaryOf } from './profile-changes';
import { isLifeOp } from './profile-life';
import { otherOf } from './profile-links';
import { blocksToStoryMd } from './story-md';
import { shownIn, withoutUnseen } from './unseen';
import { isPlainObject } from './validate';

/** What each field of a `fields` change is hidden with (a field that is not here cannot be hidden). */
const HIDDEN_AS: Record<string, readonly string[]> = { about: ['about'], born: ['born'], died: ['died'], buried: ['buried'], narrative: ['summary', 'bio'], summary: ['summary'], evidence: ['evidence'], wall: ['wall'], changes: ['changes'], group: ['group'] };

const field = (person: unknown, name: string): string => `field:${String(person)}/${name}`;
const obj = (v: unknown): Record<string, unknown> => (isPlainObject(v) ? v : {});
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';

const changeOf = (r: Row): ProfileChange | null => {
  const change = obj(r.proposed).change;
  return r.kind === 'profile' && isPlainObject(change) && isPlainObject(change.op) ? (change as unknown as ProfileChange) : null;
};
const shownOf = (r: Row): { before: Record<string, unknown>; after: Record<string, unknown> } => {
  const shown = obj(obj(obj(r.proposed).applied).shown);
  return { before: obj(shown.before), after: obj(shown.after) };
};
const madeBy = (r: Row): string[] => {
  const made = obj(obj(r.proposed).applied).made;
  return Array.isArray(made) ? made.filter(isText) : [];
};

/** The dates a proposed person was given are that person's own fields, once they are made. */
const newPersonFields = (made: string | undefined, p: unknown): string[] => (made ? [`person:${made}`, ...(['born', 'died'] as const).filter((k) => isText(obj(p)[k])).map((k) => field(made, k))] : []);

function opTouches(op: ProfileOp, r: Row): string[] {
  const page = r.person_id;
  const made = madeBy(r);
  const { before, after } = shownOf(r);
  if (isLifeOp(op)) {
    if ('mediaId' in op) return [`media:${String(op.mediaId)}`, field(page, 'media')];
    return 'id' in op ? [`${op.op.startsWith('journey') ? 'journey' : 'service'}:${op.id}`] : [];
  }
  switch (op.op) {
    case 'fields':
      return Object.keys(op.fields).flatMap((k) => (HIDDEN_AS[k] ?? []).map((f) => field(page, f)));
    case 'name-add':
    case 'name-remove':
      return [field(page, 'aka')];
    case 'life-add':
    case 'life-edit':
    case 'life-remove': {
      const lines = [...('id' in op ? [op.id] : []), ...made];
      const type = 'item' in op ? op.item.type : before.type;
      // a line of the record's own timeline or homes, or one added from "My story"
      const home = type === 'home' || lines.some((id) => /:r\d+$/.test(id));
      const timeline = !home && lines.some((id) => /:t\d+$/.test(id) || /^(self|site)-/.test(id));
      return [...lines.map((id) => `line:${id}`), ...(home ? [field(page, 'lived')] : []), ...(timeline ? [field(page, 'timeline')] : [])];
    }
    case 'portrait':
      return [`media:${op.mediaId}`, field(page, 'media'), field(page, 'photo')];
    case 'paragraph-add':
    case 'paragraph-edit':
    case 'paragraph-remove':
      return [field(page, 'bio')];
    case 'person-add':
      return newPersonFields(made[0], op.person);
    case 'connection-add':
    case 'connection-edit':
    case 'connection-remove': {
      const added = op.op === 'connection-add';
      const other = (added ? otherOf(op) : op.otherId) ?? made[0];
      const also = added ? [op.coParentId, ...(op.sharedParentIds ?? [])] : [];
      const people = [other, ...also].filter(isText).map((id) => `person:${id}`);
      // (a marriage that ended by a death says when that was)
      const byDeath = op.relation === 'partner' && ['end' in op ? op.end : null, before.end, after.end].some((e) => obj(e).reason === 'death');
      if (op.relation === 'partner') return [...people, ...[page, other].filter(isText).flatMap((id) => [field(id, 'spouses'), ...(byDeath ? [field(id, 'died')] : [])]), ...newPersonFields(made[0], newPersonIn(op))];
      const child = op.relation === 'parent' ? page : other;
      const kind = 'kind' in op && op.kind ? op.kind : (before.kind ?? after.kind);
      // which kind of parent it was is not always kept with an older change: then it may be any of them
      const fields = added && op.relation === 'sibling' ? ['parents'] : added || isText(kind) ? [parentField({ kind }), ...(added ? [] : ['leadParents'])] : PARENT_FIELDS;
      return [...people, ...(child ? fields.map((f) => field(child, f)) : []), ...newPersonFields(made[0], newPersonIn(op))];
    }
  }
}

const FACT_FIELD: Record<string, string> = { name: 'aka' };

/** Everything a stored suggestion tells of that can be hidden or removed for good. */
export function touchesOf(r: Row): string[] {
  const proposed = obj(r.proposed);
  const out = [r.person_id, r.other_person_id].filter(isText).map((id) => `person:${id}`);
  const change = changeOf(r);
  if (change) return [...new Set([...out, ...opTouches(change.op, r)])];
  if (isPlainObject(proposed.tag)) {
    const { mediaId, personId, replacesId, newPerson } = proposed.tag;
    out.push(`media:${String(mediaId)}`, ...[personId, replacesId].filter(isText).map((id) => `person:${id}`), ...newPersonFields(obj(proposed.outcome).personId as string | undefined, newPerson));
  }
  if (isPlainObject(proposed.fact)) {
    const { type, id, person, subject, other, field: of } = proposed.fact;
    out.push(...[person, subject, other].filter(isText).map((p) => `person:${p}`));
    if (isText(id)) out.push(`${type === 'service' || type === 'service-battle' ? 'service' : 'line'}:${id}`);
    if (type === 'alternate') out.push(field(subject ?? person, alternateField(of)));
    else if (FACT_FIELD[String(type)]) out.push(field(person, FACT_FIELD[String(type)]));
  }
  if (isPlainObject(proposed.journey) && isText(proposed.journey.id)) out.push(`journey:${proposed.journey.id}`);
  // what an administrator made of it: the values that went into the record
  for (const p of Array.isArray(r.patch) ? r.patch : [r.patch]) if (isPlainObject(p) && isPlainObject(p.fields)) for (const k of Object.keys(p.fields)) out.push(field(p.personId, k));
  return [...new Set(out)];
}

/** A source without the words that came with it, which may say what the change said. */
const bare = (v: unknown): unknown => (Array.isArray(v) ? v.map((s) => (isPlainObject(s) ? Object.fromEntries(Object.entries({ ...s, ...('citation' in s ? { citation: '' } : {}) }).filter(([k]) => k !== 'note' && k !== 'quote')) : s)) : v);

/**
 * The change without what `gone` names. Null: nothing of it is left to show. A change of several fields keeps the
 * others; a change of anything else is about one thing and goes whole. The same row when it touches none of it.
 */
export function without<T extends Row>(r: T, gone: (key: string) => boolean): T | null {
  const keys = touchesOf(r);
  if (!keys.some(gone)) return r;
  const change = changeOf(r);
  if (!change || change.op.op !== 'fields' || keys.some((k) => k.startsWith('person:') && gone(k))) return null;
  const { op } = change;
  const dropped = new Set(Object.keys(op.fields).filter((k) => (HIDDEN_AS[k] ?? []).some((f) => gone(field(r.person_id, f)))));
  const keep = (v: unknown): Record<string, unknown> => Object.fromEntries(Object.entries(obj(v)).filter(([k]) => !dropped.has(k)));
  const left = { op: 'fields', fields: keep(op.fields), was: keep(op.was) } as ProfileOp & { op: 'fields' };
  if (!Object.keys(left.fields).length) return null;
  const proposed = obj(r.proposed);
  const applied = isPlainObject(proposed.applied) ? proposed.applied : null;
  const shown = applied && isPlainObject(applied.shown) ? { shown: { before: keep(applied.shown.before), after: keep(applied.shown.after) } } : {};
  return {
    ...r,
    summary: summaryOf(left),
    details: '',
    sources: bare(r.sources),
    proposed: { ...proposed, change: { op: left, sources: bare(change.sources) }, ...(applied ? { applied: { ...applied, ...(Array.isArray(applied.fields) ? { fields: applied.fields.filter((k) => !dropped.has(String(k))) } : {}), ...shown } } : {}) },
  };
}

/** Takes people (or pictures) out of a value by id: from lists of ids, and from lists of things that name them. */
export function dropIds(v: unknown, ids: ReadonlySet<string>): unknown {
  const named = (x: unknown): boolean => (typeof x === 'string' ? ids.has(x) : isPlainObject(x) && [x.id, x.personId, x.person_id].some((id) => typeof id === 'string' && ids.has(id)));
  if (Array.isArray(v)) return v.filter((x) => !named(x)).map((x) => dropIds(x, ids));
  if (!isPlainObject(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, named(x) ? null : dropIds(x, ids)]));
}

/** Changes that take one thing off the site by hiding it: what the thing was goes from them with it, that it went does not. */
const HID_IT: Record<string, { key: string; words: string }> = {
  'life-remove': { key: 'line', words: 'Removed a line of the life' },
  'journey-remove': { key: 'journey', words: 'Removed a journey' },
  'picture-remove': { key: 'media', words: 'Removed a picture from the site' },
  'service-remove': { key: 'service', words: 'Removed a military service record' },
};
function tookOff<T extends Row>(r: T, gone: (key: string) => boolean): T | null {
  const op = changeOf(r)?.op as (Record<string, unknown> & { op: string }) | undefined;
  const hid = op && r.status === 'approved' ? HID_IT[op.op] : undefined;
  if (!op || !hid) return null;
  const own = `${hid.key}:${String(op.id ?? op.mediaId)}`;
  if (touchesOf(r).some((k) => k !== own && gone(k))) return null;
  const { label: _label, others: _others, ...rest } = op;
  const proposed = obj(r.proposed);
  return { ...r, summary: hid.words, details: '', proposed: { ...proposed, change: { op: rest, sources: [] }, applied: { ...obj(proposed.applied), shown: { before: null, after: null } } } };
}

const TABLES: Record<string, readonly string[]> = { person: ['person'], media: ['media'], journey: ['journey'], service: ['service_record'], line: ['event', 'occupation'] };
/** The kind an audit entry of a removal names (core/admin.ts), by the key's. */
const REMOVED_AS: Record<string, string> = { person: 'person', field: 'field', media: 'media', journey: 'journey', line: 'event' };

/** Every person a row names beside those it is about: the others in a picture or on a journey. */
const idsIn = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(idsIn) : isPlainObject(v) ? Object.values(v).flatMap(idsIn) : []);

/** A life story, a story, and the portrait before another was chosen, wherever a change keeps them. `at` is given the object and the key. */
function eachStory(proposed: unknown, at: (of: Record<string, unknown>, key: 'narrative' | 'markdown' | 'hero' | 'mediaId') => void): void {
  const { story, change, applied } = obj(proposed);
  const op = obj(obj(change).op);
  const shown = obj(obj(applied).shown);
  for (const of of [op.fields, op.was, shown.before, shown.after]) if (isPlainObject(of) && isText(of.narrative)) at(of, 'narrative');
  if (op.op === 'portrait' && isPlainObject(shown.before) && isText(shown.before.mediaId)) at(shown.before, 'mediaId');
  if (!isPlainObject(story)) return;
  // (one sent before the document is blocks: read as the document they make)
  if (!isText(story.markdown) && Array.isArray(story.body)) {
    story.markdown = blocksToStoryMd(story.body);
    delete story.body;
  }
  if (isText(story.markdown)) at(story, 'markdown');
  if (isText(story.hero)) at(story, 'hero');
}
/** The rows with nothing in their stories that is hidden or removed (core/unseen.ts): the story itself stays. */
async function storiesShown<T extends Row>(q: Queryable, rows: readonly T[]): Promise<T[]> {
  const texts: unknown[] = [];
  const media: unknown[] = [];
  const copies = rows.map((r) => {
    const proposed = isPlainObject(r.proposed) ? structuredClone(r.proposed) : r.proposed;
    eachStory(proposed, (of, key) => void (key === 'narrative' || key === 'markdown' ? texts : media).push(of[key]));
    return proposed;
  });
  if (!texts.length && !media.length) return [...rows];
  const shown = await shownIn(q, texts, { media });
  return rows.map((r, i) => {
    eachStory(copies[i], (of, key) => {
      if (key === 'narrative' || key === 'markdown') of[key] = withoutUnseen(String(of[key]), shown);
      else if (!shown.media(String(of[key]))) delete of[key];
    });
    return { ...r, proposed: copies[i] };
  });
}

/**
 * Stored suggestions as a member may read them: without anything hidden now, or removed for good since they were
 * sent (their stored words go with a removal; this also covers rows a removal of long ago left behind). An
 * administrator's lists do not come through here.
 */
export async function shownChanges<T extends Row>(q: Queryable, rows: readonly T[]): Promise<T[]> {
  if (!rows.length) return [];
  const touched = rows.map(touchesOf);
  const all = new Set(touched.flat());
  const idsOf = (kind: string): string[] => [...all].filter((k) => k.startsWith(`${kind}:`)).map((k) => k.slice(kind.length + 1));
  const gone = new Set<string>();
  const hiddenPeople = new Set((await q.query<{ id: string }>('SELECT id FROM fh.person WHERE hidden_at IS NOT NULL')).map((r) => r.id));
  for (const [kind, tables] of Object.entries(TABLES)) {
    const ids = idsOf(kind);
    if (kind === 'person') for (const id of ids) hiddenPeople.has(id) && gone.add(`person:${id}`);
    else if (ids.length) for (const t of tables) for (const r of await selectIn<{ id: string }>(q, `SELECT id FROM fh.${t}`, 'id', ids, 'AND hidden_at IS NOT NULL')) gone.add(`${kind}:${r.id}`);
  }
  const fields = await hiddenFields(q);
  for (const target of idsOf('field')) if (hides(fields, target.slice(0, target.lastIndexOf('/')), target.slice(target.lastIndexOf('/') + 1))) gone.add(`field:${target}`);
  const removed = new Map<string, number>();
  const targets = [...new Set([...all].map((k) => k.slice(k.indexOf(':') + 1)))];
  for (const r of targets.length ? await selectIn<Row>(q, 'SELECT table_name, row_id, at FROM fh.change_log', 'row_id', targets, "AND action = 'removed'") : []) {
    for (const [kind, as] of Object.entries(REMOVED_AS)) if (as === r.table_name) removed.set(`${kind}:${String(r.row_id)}`, Math.max(removed.get(`${kind}:${String(r.row_id)}`) ?? 0, new Date(r.at as Date).getTime()));
  }
  const left = rows.flatMap((r) => {
    const at = new Date((r.decided_at ?? r.created_at) as Date).getTime();
    const out = (key: string): boolean => gone.has(key) || (removed.get(key) ?? -1) >= at;
    const left = without(r, out) ?? tookOff(r, out);
    if (!left) return [];
    if (!hiddenPeople.size || !idsIn(left.proposed).some((id) => hiddenPeople.has(id))) return [left];
    return [{ ...left, proposed: dropIds(left.proposed, hiddenPeople) }];
  });
  return storiesShown(q, left);
}
