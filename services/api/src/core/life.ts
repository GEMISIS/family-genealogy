/**
 * A life over time (`GET /api/people/{id}/life`) and the evidence for each family link
 * (`GET /api/people/{id}/links`). Both read one person's rows on demand; neither returns anything
 * about a person, a field, an event or a picture an administrator has hidden.
 */

import { hiddenFieldsOf, lineShown, linkShown, partnershipsShown } from '../db/hidden';
import { yearIn } from '../db/records';
import { selectIn } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import type { MilestoneOut, OccupationOut, ServiceOut } from './facts';
import { occupationsOf, organizationsById, serviceOf, visible } from './facts';
import type { JourneyPlace } from './journeys';
import type { Snapshot } from './snapshot';
import { followsDates } from './lifespan';
import { marksOf } from '../db/site-fields';


export interface LifePlace {
  id: string;
  name: string;
  country: string | null;
  region: string | null;
  /** Coordinates when the place has them. Never guessed: null until someone records them. */
  latitude: number | null;
  longitude: number | null;
}

export interface LifeEntry {
  /**
   * What sort of item this is, which says which of the fields below it carries:
   * `fact` (the person's own birth, death, burial), `event` (a line of the research's timeline),
   * `home`, `self` (added by the person), `picture`, `journey`, `occupation`, `service`,
   * `milestone` (an office, an election, a court case, a land grant, a census entry…).
   */
  type: 'fact' | 'event' | 'home' | 'self' | 'picture' | 'journey' | 'occupation' | 'service' | 'milestone';
  /** birth | baptism | residence | work | military | migration | marriage | marriage-end | death | burial | other | picture | journey | occupation | service | education | election | office | religious | legal | property | honour | census | membership */
  kind: string;
  year: number | null;
  /** The last year of a stay (residences). */
  endYear?: number;
  /** The date as the record wrote it. */
  date: string;
  /** How the date is qualified (exact, about, before, after, between, calculated, baptism-for-birth), and the second year of a range or a double date. */
  qualifier?: string;
  yearTo?: number;
  text: string;
  /** The place as the record wrote it, and the shared place row behind it. */
  placeText: string;
  place: LifePlace | null;
  /** Source numbers cited for this line. */
  sources: number[];
  /** kind `picture`: the picture record (with `url`). */
  media?: unknown;
  /**
   * kind `journey`: one item for the whole journey, from → to (not a departure and an arrival as
   * two unrelated lines). `year` and `date` are when it left (when it arrived, if only that is
   * known); `endYear` is the year it arrived when that is later.
   */
  /** type `occupation`: the work, with its organisation and both dates. */
  occupation?: OccupationOut;
  /** type `service`: one service record with its conflict, side, unit and the battles in order. */
  service?: ServiceOut;
  /** type `milestone`: what it was, how it came out and what is particular to its kind. */
  milestone?: Pick<MilestoneOut, 'id' | 'title' | 'outcome' | 'detail' | 'organization' | 'end' | 'grade'>;
  journey?: { id: string; title: string; kind: string; means: string; vessel: string; from: JourneyPlace | null; to: JourneyPlace | null; via: JourneyPlace[]; arrive: { date: string; year: number | null }; role: string; age: string; companions: number; companionIds: string[]; grade: string };
  /**
   * Where the entry comes from: `record` (the person's own dates), `research` (the timeline and
   * homes the research wrote), `self` (added by the person themselves from their account).
   */
  origin: 'record' | 'research' | 'self';
  /** Only on a person's own entry that no administrator has approved yet (shown to them and to administrators). */
  pending?: true;
  /** kinds `marriage` and `marriage-end`, drawn from the partner link: with whom, what kind of link, and how it ended. */
  marriage?: { partnerId: string; kind: string; end: { date: string; reason: string } | null };
}

/**
 * The place a marriage's own words name ("13 May 1955, Some County"): what follows a leading date, or all
 * of it when nothing in front is a date. A partnership the research wrote keeps its place only there.
 */
export function marriagePlaceOf(written: unknown): string | null {
  if (typeof written !== 'string' || !written.trim()) return null;
  const lead = written.split(/[,(;]/)[0];
  if (!/\b\d{4}\b/.test(lead)) return written.trim();
  const rest = written.slice(lead.length);
  return rest.startsWith(',') ? rest.slice(1).trim() || null : null;
}

export interface Life {
  person: { id: string; name: string; years: string };
  /** Everything with a year, in year order. */
  entries: LifeEntry[];
  /** Facts, homes and pictures without a year: shown as a group, not placed on the line. */
  undated: LifeEntry[];
  /** Every place the entries name, once. */
  places: LifePlace[];
  /** Every source the entries cite (journeys, work, service and milestones included), by number: enough to name and open each. */
  sources: Record<string, { n: number; title: string; url?: string; kind?: string }>;
}

const KIND_ORDER: Record<string, number> = { birth: 0, baptism: 1, burial: 9, death: 8 };

export async function lifeOf(q: Queryable, snap: Snapshot, id: string, viewer?: { sub: string; isAdmin: boolean }): Promise<Life | null> {
  const row = (
    await q.query<Row>(
      'SELECT id, display_name, years_text, birth_date, birth_year, birth_place, birth_place_id, death_date, death_year, death_place, death_place_id, burial_place, burial_place_id, birth_qualifier, birth_year_to, death_qualifier, death_year_to, site_fields FROM fh.person WHERE id = $1 AND hidden_at IS NULL',
      [id],
    )
  )[0];
  if (!row) return null;
  const hidden = await hiddenFieldsOf(q, id);
  // someone's own entries that are not approved yet are theirs and the administrators' to see
  const mayPending = (r: Row) => r.review !== 'pending' || viewer?.isAdmin === true || (viewer !== undefined && r.contributed_by === viewer.sub);
  const events = (await q.query<Row>('SELECT id, kind, date_text, year, end_year, place_id, place_text, text, origin, position, review, contributed_by, title, organization_id, outcome, end_date_text, detail, date_qualifier, year_to, grade, visibility FROM fh.event WHERE person_id = $1 AND hidden_at IS NULL ORDER BY position', [id])).filter(mayPending);
  const cites = await q.query<{ event_id: string; source_id: string }>(
    'SELECT c.event_id, c.source_id FROM fh.citation c JOIN fh.event e ON e.id = c.event_id JOIN fh.source s ON s.id = c.source_id WHERE e.person_id = $1 AND s.hidden_at IS NULL ORDER BY c.position',
    [id],
  );
  const person = snap.index.people[snap.index.pos.get(id) as number];
  const mediaIds = hidden.has('media') ? [] : (person.media ?? []);
  const mediaRows = mediaIds.length ? await selectIn<Row>(q, 'SELECT id, year, taken_date, taken_year, place_id, place_text, origin, review, caption, contributed_by FROM fh.media', 'id', mediaIds, 'AND hidden_at IS NULL') : [];
  if (viewer && !hidden.has('media')) {
    const waiting = await q.query<Row>("SELECT m.id, m.year, m.taken_date, m.taken_year, m.place_id, m.place_text, m.origin, m.review, m.caption, m.contributed_by FROM fh.media m JOIN fh.media_person mp ON mp.media_id = m.id WHERE mp.person_id = $1 AND m.review = 'pending' AND m.hidden_at IS NULL", [id]);
    mediaRows.push(...waiting.filter(mayPending));
  }

  const placeIds = [row.birth_place_id, row.death_place_id, row.burial_place_id, ...events.map((e) => e.place_id), ...mediaRows.map((m) => m.place_id)].filter((x): x is string => typeof x === 'string');
  const places = new Map(
    (placeIds.length ? await selectIn<Row>(q, 'SELECT id, name, country, region, latitude, longitude FROM fh.place', 'id', placeIds) : []).map((p) => [
      String(p.id),
      { id: String(p.id), name: String(p.name), country: (p.country as string | null) ?? null, region: (p.region as string | null) ?? null, latitude: p.latitude === null ? null : Number(p.latitude), longitude: p.longitude === null ? null : Number(p.longitude) } satisfies LifePlace,
    ]),
  );
  const placeOf = (pid: unknown): LifePlace | null => (typeof pid === 'string' ? (places.get(pid) ?? null) : null);
  const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

  const all: (LifeEntry & { order: number })[] = [];
  const fact = (kind: string, date: unknown, year: unknown, placeText: unknown, placeId: unknown, qualifier?: unknown, yearTo?: unknown) => {
    if (date === null && placeText === null) return;
    const entry: LifeEntry & { order: number } = { type: 'fact', kind, year: num(year), date: typeof date === 'string' ? date : '', text: '', placeText: typeof placeText === 'string' ? placeText : '', place: placeOf(placeId), sources: [], origin: 'record', order: KIND_ORDER[kind] ?? 5 };
    if (typeof qualifier === 'string') entry.qualifier = qualifier;
    if (num(yearTo) !== null) entry.yearTo = num(yearTo) as number;
    all.push(entry);
  };
  if (!hidden.has('born')) fact('birth', row.birth_date, row.birth_year, row.birth_place, row.birth_place_id, row.birth_qualifier, row.birth_year_to);
  if (!hidden.has('died')) fact('death', row.death_date, row.death_year, row.death_place, row.death_place_id, row.death_qualifier, row.death_year_to);
  // (the year of a burial is the year of the death)
  if (!hidden.has('buried') && row.burial_place !== null) fact('burial', null, hidden.has('died') ? null : row.death_year, row.burial_place, row.burial_place_id);
  const eventOrgs = await organizationsById(q, events.map((e) => e.organization_id));
  for (const e of events) {
    const milestone = e.origin === 'milestone';
    if (!visible(e.visibility, viewer)) continue;
    if (!lineShown(hidden, e)) continue;
    // the person's own birth and death lines are already there from the record itself
    const entry: LifeEntry & { order: number } = {
      type: milestone ? 'milestone' : e.origin === 'lived' ? 'home' : e.origin === 'self' ? 'self' : 'event',
      kind: String(e.kind),
      year: num(e.year),
      date: typeof e.date_text === 'string' ? e.date_text : '',
      text: milestone ? String(e.title ?? e.text ?? '') : typeof e.text === 'string' ? e.text : '',
      placeText: typeof e.place_text === 'string' ? e.place_text : '',
      place: placeOf(e.place_id),
      sources: cites.filter((c) => c.event_id === e.id).map((c) => Number(c.source_id.slice(1))),
      origin: e.origin === 'self' ? 'self' : 'research',
      order: 5 + Number(e.position) / 1000000,
    };
    if (e.review === 'pending') entry.pending = true;
    if (e.end_year !== null) entry.endYear = Number(e.end_year);
    if (typeof e.date_qualifier === 'string') entry.qualifier = e.date_qualifier;
    if (e.year_to !== null && e.year_to !== undefined) entry.yearTo = Number(e.year_to);
    if (milestone) {
      const org = eventOrgs.get(String(e.organization_id));
      entry.milestone = {
        id: String(e.id),
        title: String(e.title ?? ''),
        outcome: typeof e.outcome === 'string' ? e.outcome : '',
        detail: e.detail ?? null,
        organization: org ? { id: String(org.id), name: String(org.name), kind: String(org.kind) } : null,
        end: { text: typeof e.end_date_text === 'string' ? e.end_date_text : '', year: num(e.end_year), qualifier: null },
        grade: typeof e.grade === 'string' ? e.grade : '',
      };
      // what the record adds in its own words stays beside the title
      if (typeof e.text === 'string' && e.text) (entry.milestone as { text?: string }).text = e.text;
    }
    all.push(entry);
  }
  // "told by them" is said of a picture only when the person added it themselves, not someone else to their page
  const ownAccount = mediaRows.some((m) => m.origin === 'self') ? (await q.query<{ id: string }>('SELECT id FROM fh.account WHERE person_id = $1', [id]))[0]?.id : undefined;
  for (const m of mediaRows) {
    // a picture that is waiting for approval is not in the shared record: it is fetched by its own route
    const record = snap.mediaById.get(String(m.id)) ?? (m.review === 'pending' ? { id: m.id, caption: m.caption ?? '', url: `/api/story/pictures/${m.id}/file` } : undefined);
    if (!record) continue;
    const entry: LifeEntry & { order: number } = { type: 'picture', kind: 'picture', year: num(m.taken_year), date: typeof m.taken_date === 'string' ? m.taken_date : typeof m.year === 'string' ? m.year : '', text: typeof m.caption === 'string' ? m.caption : '', placeText: typeof m.place_text === 'string' ? m.place_text : '', place: placeOf(m.place_id), sources: [], media: record, origin: m.origin !== 'self' ? 'research' : m.contributed_by === ownAccount ? 'self' : 'record', order: 7 };
    if (m.review === 'pending') entry.pending = true;
    all.push(entry);
  }
  // journeys: each one item, from → to, placed at the year it left
  for (const j of snap.journeysOf.get(id) ?? []) {
    const me = j.people.find((p) => p.id === id);
    const year = j.depart.year ?? j.arrive.year;
    const entry: LifeEntry & { order: number } = {
      type: 'journey',
      kind: 'journey',
      year,
      date: j.depart.date || j.arrive.date,
      text: j.title,
      placeText: [j.from?.name, j.to?.name].filter(Boolean).join(' → '),
      place: null,
      sources: j.src,
      origin: 'research',
      order: 6,
      journey: { id: j.id, title: j.title, kind: j.kind, means: j.means, vessel: j.vessel, from: j.from, to: j.to, via: j.stops.map((s) => s.place), arrive: j.arrive, role: me?.role ?? 'traveller', age: me?.age ?? '', companions: j.people.length - 1, companionIds: j.people.filter((p) => p.id !== id).map((p) => p.id), grade: me?.grade || j.grade },
    };
    if (j.depart.year !== null && j.arrive.year !== null && j.arrive.year > j.depart.year) entry.endYear = j.arrive.year;
    all.push(entry);
  }
  // work: each occupation one item, from its first year to its last
  for (const o of await occupationsOf(q, id, viewer)) {
    const entry: LifeEntry & { order: number } = { type: 'occupation', kind: 'occupation', year: o.from.year ?? o.to.year, date: o.from.text || o.to.text, text: o.title, placeText: o.placeText, place: o.place, sources: o.sources, origin: 'research', order: 6.5, occupation: o };
    if (o.from.year !== null && o.to.year !== null && o.to.year > o.from.year) entry.endYear = o.to.year;
    if (o.from.qualifier) entry.qualifier = o.from.qualifier;
    all.push(entry);
  }
  // service: each record one item with its battles; a man who changed sides has two, in their order
  for (const s of await serviceOf(q, id)) {
    const { person: _person, via: _via, name: _name, ...service } = s;
    const year = s.from.year ?? s.to.year ?? s.conflict?.from ?? null;
    const entry: LifeEntry & { order: number } = { type: 'service', kind: 'service', year, date: s.from.text || s.to.text, text: [s.conflict?.name, s.side?.name].filter(Boolean).join(', '), placeText: '', place: null, sources: s.sources, origin: 'research', order: 7 + (s.sequence ?? 0) / 100, service };
    const end = s.to.year ?? s.conflict?.to ?? null;
    if (year !== null && end !== null && end > year) entry.endYear = end;
    all.push(entry);
  }
  // The record's own birth or death and the line the research wrote for the same event in the same
  // year ("Born at …", with its sources) are one event: it is given once, with the record's date and
  // place and the research's words and sources. A date or place of birth or death changed on the site is
  // the event's from then on: the research's line folds into it all the same, its sources kept and its
  // words (which say the old date) left out.
  const marks = row.site_fields && typeof row.site_fields === 'object' ? (row.site_fields as Record<string, unknown>) : {};
  const takeLine = (kind: string, match: (x: LifeEntry) => boolean): LifeEntry | null => {
    const i = all.findIndex((x) => x.type === 'event' && x.kind === kind && x.origin === 'research' && !x.pending && match(x));
    return i < 0 ? null : all.splice(i, 1)[0];
  };
  const merge = (own: LifeEntry, line: LifeEntry) => {
    own.sources = [...own.sources, ...line.sources.filter((n) => !own.sources.includes(n))];
  };
  const agrees = (own: LifeEntry, x: LifeEntry) => x.year === own.year && (!x.placeText || !own.placeText || x.placeText === own.placeText);
  for (const own of all.filter((e) => e.type === 'fact' && (e.kind === 'birth' || e.kind === 'death'))) {
    const field = own.kind === 'birth' ? 'born' : 'died';
    const changed = !!(marks[`${field}.d`] || marks[`${field}.p`]);
    const line = takeLine(own.kind, (x) => agrees(own, x)) ?? (changed ? takeLine(own.kind, () => true) : null);
    if (!line) continue;
    merge(own, line);
    if (!agrees(own, line)) continue;
    own.text = line.text;
    own.date = own.date || line.date;
    own.placeText = own.placeText || line.placeText;
    own.place = own.place ?? line.place;
  }
  // marriages and partnerships that have a date or a place, from the links themselves, so that what is
  // changed on a link shows here; the research's line about the same marriage is the same entry
  if (!hidden.has('spouses')) {
    const unions = await q.query<Row>("SELECT id, person_a_id, person_b_id, kind, start_date, start_year, start_place, text_a, text_b, end_date, end_year, end_reason, end_place, origin FROM fh.partnership WHERE (person_a_id = $1 OR person_b_id = $1) AND grade <> 'rejected' ORDER BY position_a, id", [id]).then((rows) => partnershipsShown(snap.hidden, rows));
    const cited = unions.length ? await selectIn<Row>(q, 'SELECT c.partnership_id, c.source_id FROM fh.citation c JOIN fh.source s ON s.id = c.source_id', 'c.partnership_id', unions.map((u) => u.id), 'AND s.hidden_at IS NULL ORDER BY c.position') : [];
    for (const u of unions) {
      const partnerId = String(u.person_a_id === id ? u.person_b_id : u.person_a_id);
      const i = snap.index.pos.get(partnerId);
      const written = u.person_a_id === id ? (u.text_a ?? u.text_b) : (u.text_b ?? u.text_a);
      const date = typeof u.start_date === 'string' ? u.start_date : '';
      const placeText = typeof u.start_place === 'string' ? u.start_place : (marriagePlaceOf(written) ?? '');
      if (i === undefined) continue;
      const name = snap.index.people[i].name;
      const end = u.end_date || u.end_reason ? { date: typeof u.end_date === 'string' ? u.end_date : '', reason: typeof u.end_reason === 'string' ? u.end_reason : '' } : null;
      const sources = cited.filter((c) => c.partnership_id === u.id).map((c) => Number(String(c.source_id).slice(1)));
      // the end of it is an entry of its own, on both pages; a death is already its own fact there
      if (end && end.reason !== 'death') {
        const partnership = u.kind === 'partnership';
        const words = end.reason === 'divorce' ? `Divorced from ${name}` : end.reason === 'separation' ? `Separated from ${name}` : end.reason === 'annulment' ? 'Marriage annulled' : partnership ? `Partnership with ${name} ended` : `Marriage to ${name} ended`;
        const ended: LifeEntry & { order: number } = { type: 'event', kind: 'marriage-end', year: num(u.end_year) ?? yearIn(end.date), date: end.date, text: words, placeText: typeof u.end_place === 'string' ? u.end_place : '', place: null, sources, origin: 'record', order: 5.5, marriage: { partnerId, kind: String(u.kind), end } };
        // the research's own line about it is the same entry
        const said = takeLine('other', (x) => ended.year !== null && x.year === ended.year && /^(divorced|separated|annulled|marriage annulled)\b/i.test(x.text.trim()));
        if (said) {
          merge(ended, said);
          ended.text = said.text;
          ended.placeText = ended.placeText || said.placeText;
          ended.place = said.place;
        }
        all.push(ended);
      }
      if (!date && !placeText) continue;
      const year = num(u.start_year);
      const ended = end ? ` (ended ${[end.date, end.reason].filter(Boolean).join(', ')})` : '';
      const words = `${u.kind === 'partnership' ? 'Partners with' : 'Married'} ${name}`;
      const entry: LifeEntry & { order: number } = { type: 'event', kind: 'marriage', year, date, text: `${words}${ended}`, placeText, place: null, sources: [...sources], origin: 'record', order: 5, marriage: { partnerId, kind: String(u.kind), end } };
      const first = name.split(' ')[0];
      const line = takeLine('marriage', (x) => (year !== null && x.year === year) || x.text.includes(first));
      if (line) {
        merge(entry, line);
        // the research's words stand unless the link was changed here and they say another year
        if (u.origin !== 'site' || line.year === year) entry.text = `${line.text}${ended}`;
        entry.date = entry.date || line.date;
        if (entry.year === null) entry.year = line.year;
        entry.placeText = entry.placeText || line.placeText;
      }
      all.push(entry);
    }
  }
  const strip = ({ order: _order, ...rest }: LifeEntry & { order: number }): LifeEntry => rest;
  const dated = all.filter((e) => e.year !== null).sort((a, b) => (a.year as number) - (b.year as number) || a.order - b.order);
  const used = new Map<string, LifePlace>();
  for (const e of all) if (e.place) used.set(e.place.id, e.place);
  return {
    // the research's words, unless the dates were changed or hidden here: then the line the index serves (core/lifespan.ts)
    person: { id, name: String(row.display_name), years: followsDates(marksOf(row.site_fields)) || ['years', 'born', 'died'].some((f) => hidden.has(f)) ? (person.years ?? '') : typeof row.years_text === 'string' ? row.years_text : '' },
    entries: dated.map(strip),
    undated: all.filter((e) => e.year === null).sort((a, b) => a.order - b.order).map(strip),
    places: [...used.values()],
    sources: Object.fromEntries(
      [...new Set(all.flatMap((e) => e.sources))].flatMap((n) => {
        const s = snap.sourceByN.get(n);
        return s ? [[String(n), { n, title: s.title, ...(s.url ? { url: s.url } : {}), ...(s.kind ? { kind: s.kind } : {}) }]] : [];
      }),
    ),
  };
}

/**
 * Where a link's sources come from. `link`: cited against the link itself. `both`: none is, and these
 * are the sources that both people's own entries cite (the record's research cites sources per person;
 * the one that names two people together is cited by both). `child`: none is shared, and these are the
 * sources of the child's entry, which is where the record argues who the parents were. `none`: no source.
 */
export type LinkBasis = 'link' | 'both' | 'child' | 'none';

export interface LinkEvidence {
  parents: { id: string; name: string; kind: string; grade: string; possible: boolean; evidence: string; sources: number[]; basis: LinkBasis }[];
  children: { id: string; name: string; kind: string; grade: string; possible: boolean; evidence: string; sources: number[]; basis: LinkBasis }[];
  partners: { id: string; name: string; partnershipId: string; kind: string; grade: string; startDate: string; startPlace: string; written: string; endDate: string; endReason: string; evidence: string; sources: number[]; basis: LinkBasis }[];
}

/** The parent links and partnerships of one person with the sources cited against each (none that was turned down or is hidden, from either end). */
export async function linkEvidence(q: Queryable, snap: Snapshot, id: string): Promise<LinkEvidence> {
  const known = (pid: unknown): pid is string => typeof pid === 'string' && snap.index.pos.has(pid);
  const nameOf = (pid: string) => snap.index.people[snap.index.pos.get(pid) as number].name;
  const links = (await q.query<Row>("SELECT child_id, parent_id, kind, grade, is_possible, evidence, position FROM fh.parent_link WHERE (child_id = $1 OR parent_id = $1) AND grade <> 'rejected' AND kind <> 'step' ORDER BY position", [id])).filter((l) => linkShown(snap.hidden, l));
  const partnerships = partnershipsShown(snap.hidden, await q.query<Row>("SELECT * FROM fh.partnership WHERE (person_a_id = $1 OR person_b_id = $1) AND grade <> 'rejected'", [id]));
  const cites = await q.query<Row>(
    `SELECT c.child_id, c.parent_id, c.partnership_id, c.source_id FROM fh.citation c JOIN fh.source s ON s.id = c.source_id
      WHERE s.hidden_at IS NULL AND (c.child_id = $1 OR c.parent_id = $1 OR c.partnership_id IN (SELECT id FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1))
      ORDER BY c.position`,
    [id],
  );
  const n = (c: Row) => Number(String(c.source_id).slice(1));
  /* a person's own sources, as the record shows them (a hidden source is not in the snapshot) */
  const own = (pid: string): number[] => (known(pid) ? snap.index.people[snap.index.pos.get(pid) as number].src.filter((x) => snap.sourceByN.has(x)) : []);
  const shared = (a: string, b: string): number[] => { const theirs = new Set(own(b)); return own(a).filter((x) => theirs.has(x)); };
  const forLink = (l: Row): { sources: number[]; basis: LinkBasis } => {
    const cited = cites.filter((c) => c.child_id === l.child_id && c.parent_id === l.parent_id).map(n);
    if (cited.length) return { sources: cited, basis: 'link' };
    const both = shared(String(l.child_id), String(l.parent_id));
    if (both.length) return { sources: both, basis: 'both' };
    const ofChild = own(String(l.child_id));
    return ofChild.length ? { sources: ofChild, basis: 'child' } : { sources: [], basis: 'none' };
  };
  const forPartnership = (s: Row): { sources: number[]; basis: LinkBasis } => {
    const cited = cites.filter((c) => c.partnership_id === s.id).map(n);
    if (cited.length) return { sources: cited, basis: 'link' };
    const both = shared(String(s.person_a_id), String(s.person_b_id));
    return both.length ? { sources: both, basis: 'both' } : { sources: [], basis: 'none' };
  };
  const link = (l: Row, other: string) => ({
    id: other,
    name: nameOf(other),
    kind: String(l.kind),
    grade: String(l.grade),
    possible: l.is_possible === true,
    evidence: typeof l.evidence === 'string' ? l.evidence : '',
    ...forLink(l),
  });
  return {
    parents: links.filter((l) => l.child_id === id && known(l.parent_id)).map((l) => link(l, String(l.parent_id))),
    children: links.filter((l) => l.parent_id === id && known(l.child_id)).map((l) => link(l, String(l.child_id))),
    partners: partnerships
      .map((s) => ({ s, other: String(s.person_a_id === id ? s.person_b_id : s.person_a_id) }))
      .filter(({ other }) => known(other))
      .map(({ s, other }) => ({
        id: other,
        name: nameOf(other),
        partnershipId: String(s.id),
        kind: String(s.kind),
        grade: String(s.grade),
        startDate: typeof s.start_date === 'string' ? s.start_date : '',
        startPlace: typeof s.start_place === 'string' ? s.start_place : '',
        // the marriage as the record words it (date and place together), from either partner's side
        written: typeof s.text_a === 'string' && s.text_a ? s.text_a : typeof s.text_b === 'string' ? s.text_b : '',
        endDate: typeof s.end_date === 'string' ? s.end_date : '',
        endReason: typeof s.end_reason === 'string' ? s.end_reason : '',
        evidence: typeof s.evidence === 'string' ? s.evidence : '',
        ...forPartnership(s),
      })),
  };
}

