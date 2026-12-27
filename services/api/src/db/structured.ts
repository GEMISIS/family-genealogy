/**
 * The import of what the research holds in structured form beside the people themselves:
 *
 *  - military service: the research's list of service (`service.json`) with, where the structured
 *    file has it, each record's conflict, side, unit, how it ended, its order among one man's
 *    records, and the battles he was at;
 *  - `research/_supplements/structured.json`: organisations, work, life milestones, the people a
 *    family enslaved, other ties between people, conflicting evidence, and names.
 *
 * Wars, sides and battles are the generic ones of the seed (db/seed/conflicts.json) where the
 * research names one of them, by id or by name. Where it names something the seed does not have
 * ("Colonial militia", a skirmish), a conflict, side or battle of the family's own is made, marked
 * as such (origin 'import'; a battle is unverified), so nothing the research says is dropped.
 *
 * Like the rest of the import: a hash for each record, so a second run changes nothing; a changed
 * record is updated in place; a record the file no longer has is removed, because these belong to
 * the research (what was made on the site is never touched).
 */
import { fold } from '../core/tree';
import type { ServiceData, ServiceEntry, War } from '../core/types';
import type { FactContext, FactType, ReadFact } from './facts';
import type { Removed } from './hidden';
import { alternateField, hides } from './hidden';
import { ENDED_AS, FACTS, FactError, factRowId, factSpec, planDeleteFact, planFact, readFact } from './facts';
import { SERVICE_RECORD_COLUMNS, SERVICE_RECORD_SPEC, SERVICE_SOURCE_SPEC, sameWarName, serviceRows, serviceSourceRows, serviceYears } from './notebooks';
import { LIKENED, isLike, sameRecord } from './likeness';
import type { PlaceResolver } from './records';
import { hashOf, parseDate } from './records';
import type { Plan, TableSpec } from './sync';
import { selectIn } from './sync';
import type { Db, Row } from './types';

export const SERVICE_BATTLE_SPEC: TableSpec = { table: 'fh.service_battle', key: ['service_record_id', 'battle_id'], columns: ['service_record_id', 'battle_id', 'presence', 'outcome', 'note', 'grade', 'position', 'origin'] };

export interface SectionTally {
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
  total: number;
  /** Entries that could not be read (each is in the import's notes). */
  skipped: number;
}
const tally = (): SectionTally => ({ created: 0, updated: 0, unchanged: 0, removed: 0, total: 0, skipped: 0 });

export interface StructuredEnv {
  knownPerson(id: unknown): id is string;
  hasSource(n: number): boolean;
  resolve?: PlaceResolver;
  /** Place rows the plan inserts already; and every place there is, with whether it has coordinates. */
  plannedPlaces: Set<string>;
  skipped: string[];
  /** What was removed for good on the site: it is not made again. */
  removed: Removed;
}

const slug = (s: string): string => fold(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** How a service ended, from the research's own words, only where they plainly say so. */
export function endedAs(text: string): (typeof ENDED_AS)[number] {
  const t = text.toLowerCase();
  if (/\b(changed sides|went over to|joined the (union|confederate|british|american|patriot|loyalist))\b/.test(t)) return 'changed-sides';
  if (/\bdesert/.test(t)) return 'deserted';
  if (/^(died|killed)\b|\bserved until his death\b|\bdied (in service|of)\b/.test(t)) return 'died';
  if (/^captured\b/.test(t)) return 'captured';
  if (/\bmustered out\b/.test(t)) return 'mustered-out';
  if (/^discharged\b|\bdischarged\b/.test(t)) return 'discharged';
  return 'unknown';
}

interface Known {
  conflicts: Map<string, { id: string; name: string; from: number | null; to: number | null }>;
  sides: Map<string, { id: string; conflict: string; name: string }>;
  battles: Map<string, { id: string; conflict: string; name: string }>;
  orgByName: Map<string, string>;
  orgs: Set<string>;
  places: Map<string, boolean>;
}

/** Everything the import may point at that is already there. */
async function known(db: Db): Promise<Known> {
  const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  return {
    conflicts: new Map((await db.query<Row>('SELECT id, name, from_year, to_year FROM fh.conflict')).map((r) => [String(r.id), { id: String(r.id), name: String(r.name), from: num(r.from_year), to: num(r.to_year) }])),
    sides: new Map((await db.query<Row>('SELECT id, conflict_id, name FROM fh.conflict_side')).map((r) => [String(r.id), { id: String(r.id), conflict: String(r.conflict_id), name: String(r.name) }])),
    battles: new Map((await db.query<Row>('SELECT id, conflict_id, name FROM fh.battle')).map((r) => [String(r.id), { id: String(r.id), conflict: String(r.conflict_id), name: String(r.name) }])),
    orgByName: new Map((await db.query<Row>('SELECT id, name FROM fh.organization')).map((r) => [fold(String(r.name)), String(r.id)])),
    orgs: new Set((await db.query<Row>('SELECT id FROM fh.organization')).map((r) => String(r.id))),
    places: new Map((await db.query<Row>('SELECT id, latitude FROM fh.place')).map((r) => [String(r.id), r.latitude !== null])),
  };
}

export interface StructuredReport {
  service: SectionTally;
  battles: { links: number; ownBattles: number; ownConflicts: number; ownSides: number };
  sections: Record<string, SectionTally>;
  /**
   * Entries that may be a record an administrator removed, in other words: not made, for an administrator to look at.
   * By section: the ids they would have had, and their places in the file (from 1).
   */
  held: Record<string, { id: string; entry: number }[]>;
}

/** The sections of the structured file, in the order they are written, with the kind of record each holds. */
const SECTIONS: [string, FactType][] = [
  ['organizations', 'organization'],
  ['occupations', 'occupation'],
  ['milestones', 'milestone'],
  ['enslaved', 'enslaved'],
  ['associations', 'association'],
  ['alternate_facts', 'alternate'],
  ['names', 'name'],
];

export async function planStructured(db: Db, plan: Plan, service: ServiceData | null | undefined, structuredFile: unknown, env: StructuredEnv): Promise<StructuredReport> {
  const file = structuredFile && typeof structuredFile === 'object' && !Array.isArray(structuredFile) ? (structuredFile as Record<string, unknown>) : null;
  const have = await known(db);
  for (const id of env.plannedPlaces) if (!have.places.has(id)) have.places.set(id, false);
  const report: StructuredReport = { service: tally(), battles: { links: 0, ownBattles: 0, ownConflicts: 0, ownSides: 0 }, sections: {}, held: {} };
  const ctx: FactContext = {
    hasPerson: (id) => env.knownPerson(id),
    hasSource: env.hasSource,
    orgId: (name) => (have.orgs.has(name) ? name : have.orgByName.get(fold(name))),
    hasRef: (table, id) => (table === 'conflict' ? have.conflicts.has(id) : table === 'conflict_side' ? have.sides.has(id) : table === 'battle' ? have.battles.has(id) : table === 'organization' ? have.orgs.has(id) : true),
  };
  const common = { resolve: env.resolve, planned: env.plannedPlaces, knownPlaces: have.places, knownOrgs: have.orgs, action: 'import', origin: 'import' };
  // an organisation or place this plan makes is there for every later record
  const made = (fact: ReadFact) => {
    for (const id of fact.orgs.keys()) have.orgs.add(id);
    for (const [id, o] of fact.orgs) have.orgByName.set(fold(o.name), id);
    for (const [id, p] of fact.places) if (!have.places.has(id)) have.places.set(id, p.lat !== undefined);
    if (fact.spec.type === 'organization') {
      have.orgs.add(String(fact.row.id));
      have.orgByName.set(fold(String(fact.row.name)), String(fact.row.id));
    }
  };

  // --- organisations first: work, milestones and service units point at them by name -------------
  const section = async (name: string, type: FactType): Promise<void> => {
    const raw = file?.[name];
    if (raw === undefined || raw === null) return;
    // a list, or records keyed by person id
    const entries: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'object' ? Object.entries(raw as Record<string, unknown>).flatMap(([person, list]) => (Array.isArray(list) ? list : [list]).map((e) => (e && typeof e === 'object' ? { person, ...(e as object) } : e))) : [];
    const spec = FACTS[type];
    const t = (report.sections[name] = tally());
    const canHide = spec.table === 'event' || spec.table === 'occupation' || spec.table === 'enslaved_record';
    const rows = await db.query<Row>(`SELECT ${spec.key.join(', ')}, import_hash, origin${canHide ? ', hidden_at, hidden_by' : ''} FROM fh.${spec.table}${spec.only ? ` WHERE ${spec.only}` : ''}`);
    const stored = new Map(rows.map((r) => [factRowId(spec, r), r]));
    // the file's own rows: an organisation that was only made because a record named it is not one of them
    const mine = (r: Row) => r.import_hash !== null && (spec.table === 'event' || r.origin === 'import');
    const wanted = new Set<string>();
    const changed: { fact: ReadFact; hash: string }[] = [];
    const fresh: Row[] = [];
    // removed for good on the site, itself or with the field it is part of
    const gone = (key: string, row: Row): boolean => env.removed.records.has(`${spec.table}|${key}`) || (type === 'milestone' ? env.removed.events.has(key) : type === 'name' ? hides(env.removed.fields, row.person_id, 'aka') : type === 'alternate' && row.subject_table === 'person' && hides(env.removed.fields, row.subject_id, alternateField(row.field)));
    for (const [i, entry] of entries.entries()) {
      let fact: ReadFact;
      try {
        fact = readFact(type, entry, ctx, { lenient: true });
      } catch (e) {
        if (!(e instanceof FactError)) throw e;
        t.skipped++;
        env.skipped.push(`${name} entry ${i + 1}: ${e.message} Left out.`);
        continue;
      }
      // two entries that say the same thing are two records all the same
      let key = factRowId(spec, fact.row);
      for (let n = 2; wanted.has(key); n++) {
        fact.row.id = `${String(fact.row.id).replace(/~\d+$/, '')}~${n}`;
        key = factRowId(spec, fact.row);
      }
      wanted.add(key);
      t.total++;
      if (fact.dropped.length) env.skipped.push(`${name} entry ${i + 1}: points at ${fact.dropped.length} thing(s) the workspace does not have`);
      const hash = hashOf(entry);
      const old = stored.get(key);
      if (!old && gone(key, fact.row)) t.unchanged++;
      else if (!old && LIKENED.includes(type) && env.removed.likes.some((like) => isLike(type, fact.row, like))) {
        // reworded, it has another id: it does not come in by that alone
        (report.held[name] ??= []).push({ id: key, entry: i + 1 });
        env.skipped.push(`${name} entry ${i + 1}: may be a record that was removed for good on the site, in other words. Held for an administrator.`);
        t.unchanged++;
      } else if (!old) {
        fresh.push(fact.row);
        await planFact(db, plan, fact, { ...common, importHash: hash, position: i, stored: null });
        made(fact);
        t.created++;
      } else {
        made(fact);
        if (!mine(old) && old.origin !== 'import') t.unchanged++;
        else if (old.import_hash !== hash) changed.push({ fact, hash });
        else t.unchanged++;
      }
    }
    for (const c of changed) {
      await planFact(db, plan, c.fact, { ...common, importHash: c.hash });
      made(c.fact);
      t.updated++;
    }
    // A record is known by what it says, so one the research has reworded is another record: when the one it
    // takes the place of was hidden, so is it (db/likeness.ts).
    const lost = canHide && fresh.length ? [...stored].filter(([key, old]) => !wanted.has(key) && mine(old) && old.hidden_at !== null).map(([key]) => key) : [];
    if (lost.length) {
      for (const old of await selectIn<Row>(db, `SELECT * FROM fh.${spec.table}`, 'id', lost)) {
        for (const now of fresh) {
          if (!sameRecord(type, now, old)) continue;
          plan.statement(`UPDATE fh.${spec.table} SET hidden_at = $2, hidden_by = $3 WHERE id = $1`, [now.id, old.hidden_at, old.hidden_by], 1);
        }
      }
    }
    for (const [key, old] of stored) {
      if (wanted.has(key) || !mine(old)) continue;
      planDeleteFact(plan, spec, old);
      plan.log({ table: spec.table, rowId: key, action: 'import', before: { import_hash: old.import_hash }, after: null, detail: { type } });
      t.removed++;
    }
  };
  await section('organizations', 'organization');

  // --- military service -----------------------------------------------------------------------------
  // wars, sides and battles: the seed's where the research names one, else the family's own
  const conflictFor = (given: string, war?: War): string => {
    if (have.conflicts.has(given)) return given;
    const name = war?.label ?? given;
    const from = typeof war?.from === 'number' ? war.from : null;
    const to = typeof war?.to === 'number' ? war.to : null;
    for (const c of have.conflicts.values()) if (c.id === war?.id || sameWarName({ name: c.name, from: c.from, to: c.to }, { name, from, to }) || fold(c.name) === fold(given)) return c.id;
    const id = war?.id ?? (slug(given) || 'conflict');
    const kind = war?.span || /militia|peacetime|cold war|garrison/i.test(name) ? 'peacetime-service' : /not identified|unidentified|unknown/i.test(name) || (from === null && to === null) ? 'unknown' : 'war';
    plan.insert(factSpec(FACTS.conflict), { id, name, kind, from_year: from, to_year: to, summary: null, source_url: null, historical_event_id: null }, { origin: 'import', position: 1000 + have.conflicts.size });
    have.conflicts.set(id, { id, name, from, to });
    report.battles.ownConflicts++;
    return id;
  };
  const sideFor = (conflict: string, given: string): string | null => {
    if (!given) return null;
    if (have.sides.get(given)?.conflict === conflict) return given;
    for (const s of have.sides.values()) if (s.conflict === conflict && fold(s.name) === fold(given)) return s.id;
    const id = `${conflict}:${slug(given) || 'side'}`;
    if (!have.sides.has(id)) {
      plan.insert(factSpec(FACTS.side), { id, conflict_id: conflict, name: given }, { origin: 'import', position: 100 + have.sides.size });
      have.sides.set(id, { id, conflict, name: given });
      report.battles.ownSides++;
    }
    return id;
  };
  const battleFor = (conflict: string, id: string, name: string): string => {
    if (id && have.battles.has(id)) return id;
    for (const b of have.battles.values()) if (b.conflict === conflict && fold(b.name) === fold(name)) return b.id;
    // named in the family's research and not (yet) matched to a battle of the seed: kept, marked unverified
    const own = `${conflict}:${slug(name) || 'battle'}`;
    if (!have.battles.has(own)) {
      plan.insert(factSpec(FACTS.battle), { id: own, conflict_id: conflict, name, kind: 'battle', place_id: null, place_text: null, from_date_text: null, from_year: null, from_qualifier: null, to_date_text: null, to_year: null, summary: null, source_url: null, is_verified: false }, { origin: 'import', position: 10000 + have.battles.size });
      have.battles.set(own, { id: own, conflict, name });
      report.battles.ownBattles++;
    }
    return own;
  };

  const structuredService = new Map<string, Record<string, unknown>[]>();
  for (const x of Array.isArray(file?.service) ? (file.service as unknown[]) : []) {
    if (!x || typeof x !== 'object') continue;
    const e = x as Record<string, unknown>;
    const id = str(e.service_id) || str(e.id);
    if (!id) continue;
    const list = structuredService.get(id);
    if (list) list.push(e);
    else structuredService.set(id, [e]);
  }
  for (const list of structuredService.values()) list.sort((a, b) => Number(a.order ?? 1) - Number(b.order ?? 1));

  if (service && Array.isArray(service.entries)) {
    const wars = (Array.isArray(service.wars) ? service.wars : []).filter((w): w is War => Boolean(w) && typeof w.id === 'string');
    const warById = new Map(wars.map((w) => [w.id, w]));
    const stored = new Map((await db.query<{ id: string; import_hash: string | null; origin: string | null }>('SELECT id, import_hash, origin FROM fh.service_record')).map((r) => [r.id, r]));
    const wanted = new Set<string>();
    const cited = (numbers: number[]) => numbers.filter(env.hasSource);
    const t = report.service;

    interface Wanted {
      id: string;
      row: Row;
      sources: number[];
      battles: Row[];
      hash: string;
      after: unknown;
    }
    const list: Wanted[] = [];
    const entriesById = new Map<string, { e: ServiceEntry; i: number }>();
    service.entries.forEach((e, i) => {
      if (!e || typeof e.id !== 'string' || typeof e.war !== 'string' || typeof e.name !== 'string' || entriesById.has(e.id)) return;
      if (!warById.has(e.war)) return void env.skipped.push(`service record ${e.id}: its war is not in the list of wars`);
      if (typeof e.person === 'string' ? !env.knownPerson(e.person) : !env.knownPerson(e.via)) return void env.skipped.push(`service record ${e.id}: for a person the workspace does not have`);
      entriesById.set(e.id, { e, i });
    });
    const build = (id: string, base: { e: ServiceEntry; i: number } | undefined, x: Record<string, unknown> | undefined, nth: number): void => {
      // the research's own entry, or (for a record only the structured file has) one made from what that says
      const e: ServiceEntry = base?.e ?? ({ id, war: '', person: env.knownPerson(x?.person_id) ? (x?.person_id as string) : null, name: str(x?.person_name), via: env.knownPerson(x?.via_person_id) ? (x?.via_person_id as string) : undefined, grade: str(x?.grade) || 'lead', src: [] } as ServiceEntry);
      const war = warById.get(e.war);
      const rows = serviceRows(e, base?.i ?? 100000 + list.length, war);
      const row: Row = { ...rows.record, id };
      if (row.via_person_id !== null && !env.knownPerson(row.via_person_id)) row.via_person_id = null;
      if (row.person_id === null && row.via_person_id === null) return void env.skipped.push(`service record ${id}: for a person the workspace does not have`);
      // a second record of the same entry (a man who changed sides) is not in the research's own list
      if (nth > 0 || !base) row.war_key = null;
      const conflict = conflictFor(str(x?.conflict_id) || str(x?.conflict) || e.war, x?.conflict ? (have.conflicts.has(str(x.conflict)) ? undefined : (war ?? { id: '', label: str(x.conflict_name) || str(x.conflict), from: null, to: null, count: 0 })) : war);
      row.conflict_id = conflict;
      row.side_id = sideFor(conflict, str(x?.side_id) || str(x?.side) || str(e.side));
      const unit = str(x?.unit) || str(e.unit);
      row.organization_id = unit ? (ctx.orgId?.(unit) ?? null) : null;
      if (x) {
        if (nth > 0 || !base) {
          // a record the research's own list does not have says everything itself
          for (const [from, to] of [['unit', 'unit'], ['rank', 'rank'], ['from', 'from_text'], ['to', 'to_text'], ['fate', 'fate']] as const) row[to] = typeof x[from] === 'string' ? x[from] : null;
          const years = serviceYears({ from: str(x.from), to: str(x.to) }, have.conflicts.get(conflict));
          Object.assign(row, { from_year: years.from, to_year: years.to, from_qualifier: parseDate(x.from).qualifier, to_qualifier: parseDate(x.to).qualifier });
        }
        row.ended_text = str(x.ended_as) || null;
        row.ended_as = row.ended_text ? endedAs(String(row.ended_text)) : null;
        row.sequence = typeof x.order === 'number' ? x.order : null;
        if (typeof x.grade === 'string' && x.grade) row.grade = x.grade;
      }
      const sources = cited(nth > 0 && Array.isArray(x?.src) ? (x.src as unknown[]).filter((n): n is number => typeof n === 'number') : rows.sources.length ? rows.sources : Array.isArray(x?.src) ? (x.src as unknown[]).filter((n): n is number => typeof n === 'number') : []);
      const battles: Row[] = [];
      for (const b of Array.isArray(x?.battles) ? (x.battles as Record<string, unknown>[]) : []) {
        if (!b || typeof b !== 'object') continue;
        const battle = battleFor(conflict, str(b.battle_id) || str(b.battle), str(b.battle_name) || str(b.battle));
        if (battles.some((r) => r.battle_id === battle)) continue;
        const link = readFact('service-battle', { service: id, battle, presence: b.presence, outcome: b.outcome, note: b.note, grade: b.grade }, { ...ctx, hasRef: undefined }, { lenient: true }).row;
        battles.push({ ...link, position: battles.length, origin: 'import' });
      }
      list.push({ id, row, sources, battles, hash: hashOf({ v: 3, e: base?.e ?? null, x: x ?? null }), after: base?.e ?? x });
    };
    for (const [id, base] of entriesById) {
      const extra = structuredService.get(id) ?? [];
      build(id, base, extra[0], 0);
      extra.slice(1).forEach((x, k) => build(`${id}~${k + 2}`, base, x, k + 1));
    }
    for (const [id, extra] of structuredService) if (!entriesById.has(id)) extra.forEach((x, k) => build(k === 0 ? id : `${id}~${k + 1}`, undefined, x, k));

    // two records of one man in one conflict, in order, each with its own side: the earlier one ended by his changing sides
    const byMan = new Map<string, Wanted[]>();
    for (const w of list) {
      if (w.row.person_id === null || w.row.sequence === null) continue;
      const key = `${String(w.row.person_id)}|${String(w.row.conflict_id)}`;
      const group = byMan.get(key);
      if (group) group.push(w);
      else byMan.set(key, [w]);
    }
    for (const group of byMan.values()) {
      group.sort((a, b) => Number(a.row.sequence) - Number(b.row.sequence));
      for (let k = 0; k + 1 < group.length; k++) {
        const [a, b] = [group[k], group[k + 1]];
        if (a.row.side_id && b.row.side_id && a.row.side_id !== b.row.side_id && (a.row.ended_as === null || a.row.ended_as === 'unknown')) {
          a.row.ended_as = 'changed-sides';
          a.hash = hashOf({ h: a.hash, changed: true });
        }
      }
    }

    const changedIds = list.filter((w) => stored.has(w.id) && stored.get(w.id)?.import_hash !== w.hash).map((w) => w.id);
    const oldRows = changedIds.length ? new Map((await selectIn<Row>(db, `SELECT ${SERVICE_RECORD_COLUMNS.join(', ')} FROM fh.service_record`, 'id', changedIds)).map((r) => [String(r.id), r])) : new Map<string, Row>();
    const oldSources = changedIds.length ? await selectIn<Row>(db, 'SELECT service_record_id, source_id, position FROM fh.service_record_source', 'service_record_id', changedIds) : [];
    const oldBattles = changedIds.length ? await selectIn<Row>(db, `SELECT ${SERVICE_BATTLE_SPEC.columns.join(', ')} FROM fh.service_battle`, 'service_record_id', changedIds) : [];
    for (const w of list) {
      wanted.add(w.id);
      t.total++;
      report.battles.links += w.battles.length;
      const old = stored.get(w.id);
      if (!old) {
        plan.insert(SERVICE_RECORD_SPEC, w.row, { import_hash: w.hash, origin: w.row.war_key === null ? 'import' : null });
        for (const link of serviceSourceRows(w.id, w.sources)) plan.insert(SERVICE_SOURCE_SPEC, link);
        for (const b of w.battles) plan.insert(SERVICE_BATTLE_SPEC, b);
        plan.log({ table: 'service_record', rowId: w.id, action: 'import', before: null, after: w.after });
        t.created++;
      } else if (old.origin === 'site') t.unchanged++;
      else if (old.import_hash !== w.hash) {
        plan.update(SERVICE_RECORD_SPEC, w.row, { import_hash: w.hash });
        plan.diff(SERVICE_SOURCE_SPEC, oldSources.filter((s) => s.service_record_id === w.id), serviceSourceRows(w.id, w.sources));
        plan.diff(SERVICE_BATTLE_SPEC, oldBattles.filter((b) => b.service_record_id === w.id && b.origin === 'import'), w.battles);
        plan.log({ table: 'service_record', rowId: w.id, action: 'import', before: oldRows.get(w.id) ?? null, after: w.after });
        t.updated++;
      } else t.unchanged++;
    }
    const gone = [...stored.values()].filter((r) => r.origin !== 'site' && !wanted.has(r.id)).map((r) => r.id);
    if (gone.length) {
      for (const link of await selectIn<Row>(db, 'SELECT service_record_id, source_id FROM fh.service_record_source', 'service_record_id', gone)) plan.delete(SERVICE_SOURCE_SPEC, { service_record_id: link.service_record_id, source_id: link.source_id });
      for (const link of await selectIn<Row>(db, 'SELECT service_record_id, battle_id FROM fh.service_battle', 'service_record_id', gone)) plan.delete(SERVICE_BATTLE_SPEC, { service_record_id: link.service_record_id, battle_id: link.battle_id });
      for (const id of gone) {
        plan.delete(SERVICE_RECORD_SPEC, { id });
        plan.log({ table: 'service_record', rowId: id, action: 'import', before: { import_hash: stored.get(id)?.import_hash ?? null }, after: null });
      }
      t.removed = gone.length;
    }
  }

  // --- the rest of the structured file --------------------------------------------------------------
  for (const [name, type] of SECTIONS.slice(1)) await section(name, type);
  return report;
}
