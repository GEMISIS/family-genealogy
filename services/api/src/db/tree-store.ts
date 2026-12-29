/**
 * Reading the record out of the database.
 *
 * `loadRecord` is the cold start: a handful of set-based queries (people without their long texts,
 * parent links, partnerships, who cites what, sources, pictures, chapter headings, the notebooks),
 * turned back into the shapes the in-memory index is built from. It runs in one transaction, so
 * every table is read as of the same instant, the tree version included.
 *
 * `loadPersonHeavy` is what one profile page adds on demand: the long texts and the timeline with
 * its citations. `loadPeopleFull` gives whole records by id, for comparing before a write.
 *
 * Rows an administrator has hidden are left out here, for everyone: nothing downstream of this
 * module can serve them. The admin routes that list hidden things read the tables themselves.
 */
import type { Journey, JourneyPlace } from '../core/journeys';
import type { ActionsData, Media, Meta, Person, RawData, ServiceData, Source, Story, Union, VisitData, VisitEntry, WallsData } from '../core/types';
import type { HistoricalEvent, HistoricalEventRow } from './notebooks';
import { HISTORICAL_EVENT_COLUMNS, PLACE_TO_VISIT_COLUMNS, SERVICE_RECORD_COLUMNS, historyOf, serviceEntryOf, visitEntryOf } from './notebooks';
import type { EventRow, LinkRow, MediaPersonRow, MediaRow, PartnershipRow, PeopleRows, PersonNameRow, PersonRow, SourceFileRow, SourceRow, StoryRow } from './records';
import { PERSON_COLUMNS, PERSON_HEAVY_COLUMNS, PERSON_NAME_COLUMNS, assemblePeople, copiesOf, livedPlaces, mediaFileOf, mediaOf, partnershipIdOf, sourceOf, storyOf, yearIn } from './records';
import { storedMarkdown } from './story-writer';
import { UNCONFIRMED_KIND, unconfirmedIn } from '../core/join';
import { storyMdRefs } from '../core/story-md';
import { selectIn } from './sync';
import { servedNarrative } from './narrative';
import { shownIn, withoutUnseen } from '../core/unseen';
import { addDerivedBirthSurnames, addNameParts } from './name-parts';
import type { Db, Queryable, Row } from './types';
import { lifespanOf, siteYears } from '../core/lifespan';
import type { HiddenFields } from './hidden';
import { PARENT_FIELDS, forgetPlace, hiddenFields, hiddenFieldsOf, hiddenOf, hides, joinedTo, linkShown, partnershipShown, partnershipsShown } from './hidden';
import { marksOf } from './site-fields';

const HEAVY = new Set<string>(PERSON_HEAVY_COLUMNS);
const LIGHT_COLUMNS = PERSON_COLUMNS.filter((c) => !HEAVY.has(c));
const numberOfSource = (sourceId: string): number => Number(sourceId.slice(1));

export interface SourceFileBrief {
  id: string;
  sourceId: string;
  bucket: string;
  key: string;
  role: string;
  page: number;
  contentType: string | null;
  bytes: number | null;
  name: string | null;
}

/** One person in one picture: where they are in it, when somebody has marked that. */
export interface MediaTag {
  personId: string;
  /** Fractions of the picture's width and height, from its top left corner. */
  region: { x: number; y: number; w: number; h: number } | null;
  /** What is written there (a name on a headstone). */
  label: string | null;
  /** Place in the row from left to right, 1 first; null when nobody has said. */
  order: number | null;
  /** Shown in the picture's list of people (false: only their portrait is cut from it). */
  listed: boolean;
  position: number;
}

/** A dated home: where someone was living in `year`, at town level. */
export interface Home {
  year: number;
  endYear: number | null;
  place: string;
  cc: string | null;
  rg: string | null;
  lat: number | null;
  lon: number | null;
  /** What says they lived there then: a home on record (the research's or their own), or a census that counted them there. */
  basis: 'home' | 'census';
}

export interface LoadedRecord {
  version: number;
  raw: RawData;
  /** The people of each picture with their regions, in the order they are listed. */
  tags: Map<string, MediaTag[]>;
  /** Dated homes of each person, earliest first. */
  homes: Map<string, Home[]>;
  /** The shared timeline, earliest first. */
  history: HistoricalEvent[];
  /** The chapters each person appears in (listed, on a card or named in the text), in chapter order. */
  storiesOf: Map<string, string[]>;
  /** Journeys (hidden ones left out), in the record's order, with only what is itself visible hanging off them. */
  journeys: Journey[];
  /** Names recorded beside each person's own record (married names, spellings, nicknames), for search. */
  namesOf: Map<string, string[]>;
  /** For the list of chapters: the words in each (its reading time) and the places it is about, by slug. */
  storyStats: Map<string, { words: number; places: string[]; cards: string[]; about: string[] }>;
  /** (source number, person id) for every citation made on a line of someone's timeline. */
  timelineCitations: [number, string][];
  /** Scans and saved copies of each source, in page order (hidden ones left out). */
  files: Map<number, SourceFileBrief[]>;
  /** The fields an administrator has hidden: already left out of everything above; for what is read beside it. */
  hidden: HiddenFields;
}

/** Document kinds the snapshot is built from (the live task state is read by core/actions.ts itself). */
export const NOTEBOOK_KINDS = ['meta', 'service', 'visit', 'action-list', 'action', 'wall-list', 'wall'] as const;

export async function treeVersion(q: Queryable): Promise<number> {
  const rows = await q.query<{ version: number | string }>('SELECT version FROM fh.tree_version WHERE id = 1');
  return rows.length ? Number(rows[0].version) : 0;
}

const END_WORD: Record<string, string> = { divorce: 'divorced', separation: 'separated', annulment: 'annulled', other: 'ended' };

/**
 * What the index and the profile say of each partner: `unions` (kind, start, end; a recorded death ends a link that
 * names no end of its own), and, for a divorce, separation, annulment or other end recorded on the link, the same in the record's words for the marriage
 * ("1970, Dunmere; divorced 1984"). Only the served copy: a record that is written never carries either.
 */
function addUnions(people: Person[], partnerships: readonly PartnershipRow[]): void {
  const rows = new Map(partnerships.filter((s) => s.grade !== 'rejected').map((s) => [partnershipIdOf(s.person_a_id, s.person_b_id), s]));
  const byId = new Map(people.map((p) => [p.id, p]));
  const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  const year = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  for (const person of people) {
    if (!person.spouses.length) continue;
    person.unions = person.spouses.map((spouse) => {
      const link = rows.get(partnershipIdOf(person.id, spouse.id));
      if (!link) return { id: spouse.id, kind: 'marriage', start: null, end: null };
      const startD = text(link.start_date);
      const union: Union = { id: spouse.id, kind: link.kind, start: startD || year(link.start_year) !== null ? { d: startD, year: year(link.start_year) } : null, end: null };
      const d = text(link.end_date);
      const reason = text(link.end_reason);
      const place = text(link.end_place);
      if (d || reason || place) {
        union.end = { reason, d, year: year(link.end_year) ?? yearIn(d), ...(place ? { p: place } : {}), by: 'link' };
        const word = END_WORD[reason ?? 'other'] ?? 'ended';
        // a death is its own fact; words that say the end already (the research's, or saved back from a page) are left as they are
        if (reason !== 'death' && !/divorc|annul|separat|ended/i.test(spouse.m ?? '')) {
          const began = spouse.m ?? (link.kind === 'marriage' ? [startD, text(link.start_place)].filter(Boolean).join(', ') : '');
          const ended = [[word, d].filter(Boolean).join(' '), place].filter(Boolean).join(', ');
          if (spouse.m || link.kind === 'marriage') spouse.m = [began, ended].filter(Boolean).join('; ');
        }
      } else {
        const dead = [person, byId.get(spouse.id)].flatMap((p) => (p?.died ? [{ who: p.id, d: p.died.d ?? null, year: yearIn(p.died.d) }] : []));
        const first = dead.sort((a, b) => (a.year ?? 99999) - (b.year ?? 99999))[0];
        if (first) union.end = { reason: 'death', d: first.d, year: first.year, by: 'death', who: first.who };
      }
      return union;
    });
  }
}

/** Who added themselves, and the parents they named, with their partnership (core/joined.ts): marked until an administrator has confirmed them, or graded them otherwise. */
function markUnconfirmed(people: Person[], pages: readonly { id: string; body: unknown }[]): void {
  if (!pages.length) return;
  const byId = new Map(people.map((p) => [p.id, p]));
  for (const { id, body } of pages) {
    const said = unconfirmedIn(body), p = byId.get(id);
    if (!said || p?.status !== 'probable') continue;
    p.unconfirmed = said.how;
    for (const u of said.partnership ? (p.unions ?? []) : []) {
      if (partnershipIdOf(id, u.id) !== said.partnership) continue;
      for (const side of [u, byId.get(u.id)?.unions?.find((x) => x.id === id)]) if (side) side.unconfirmed = true;
    }
  }
}

export async function loadRecord(db: Db): Promise<LoadedRecord> {
  return db.tx(async (q) => {
    const version = await treeVersion(q);
    const people = await q.query<PersonRow>(`SELECT ${LIGHT_COLUMNS.join(', ')}, site_fields FROM fh.person WHERE hidden_at IS NULL ORDER BY position, id`);
    const hidden = await hiddenFields(q);
    const names = await q.query<PersonNameRow>(`SELECT ${PERSON_NAME_COLUMNS.join(', ')} FROM fh.person_name`);
    const links = await q.query<LinkRow>('SELECT child_id, parent_id, kind, grade, is_possible, step_timing, via_parent_id, position, step_position, origin FROM fh.parent_link');
    const allPartnerships = await q.query<PartnershipRow>('SELECT id, person_a_id, person_b_id, kind, start_date, start_year, start_place, end_date, end_year, end_reason, end_place, text_a, text_b, position_a, position_b, grade FROM fh.partnership');
    const partnerships = partnershipsShown(hidden, allPartnerships);
    const sourceRows = await q.query<SourceRow>('SELECT id, number, title, kind, url, says, quote, checked, origin, dead_link, wayback_url, copy_kept, held_by, reference FROM fh.source WHERE hidden_at IS NULL ORDER BY position, number');
    const personCites = await q.query<{ person_id: string; source_id: string }>('SELECT person_id, source_id FROM fh.citation WHERE person_id IS NOT NULL AND field IS NULL ORDER BY person_id, position');
    const eventCites = await q.query<{ person_id: string; source_id: string }>(
      "SELECT e.person_id, c.source_id FROM fh.citation c JOIN fh.event e ON e.id = c.event_id WHERE e.hidden_at IS NULL AND e.review = 'approved' AND e.origin = 'timeline'",
    );
    const fileRows = await q.query<SourceFileRow>('SELECT id, source_id, bucket, s3_key, role, page_number, content_type, bytes, original_name FROM fh.source_file WHERE hidden_at IS NULL ORDER BY source_id, page_number, id');
    const mediaRows = await q.query<MediaRow>("SELECT id, s3_key, avatar_s3_key, kind, caption, year, credit, page_url, rights, width, height, gallery_hidden, position, origin, place_text FROM fh.media WHERE hidden_at IS NULL AND review = 'approved' ORDER BY position, id");
    const mediaPeople = (await q.query<MediaPersonRow & { region_x: number | null; region_y: number | null; region_w: number | null; region_h: number | null; label: string | null; tag_order: number | null }>(
      'SELECT media_id, person_id, is_profile_picture, position, person_position, region_x, region_y, region_w, region_h, label, tag_order FROM fh.media_person',
    ))
      // someone whose pictures are hidden is in no picture, and one whose portrait is hidden is nobody's portrait
      .filter((mp) => !hides(hidden, mp.person_id, 'media'))
      .map((mp) => (mp.is_profile_picture && hides(hidden, mp.person_id, 'photo') ? { ...mp, is_profile_picture: false } : mp));
    const storyRows = await q.query<StoryRow>('SELECT slug, position, branch_id, side, kicker, title, dek, hero FROM fh.story WHERE hidden_at IS NULL ORDER BY position, slug');
    const storyMoved = await q.query<{ slug: string; moved_to: string }>('SELECT slug, moved_to FROM fh.story WHERE moved_to IS NOT NULL ORDER BY slug');
    const storyPeople = await q.query<{ story_slug: string; person_id: string; position: number; in_list: boolean | null }>('SELECT story_slug, person_id, position, in_list FROM fh.story_person ORDER BY story_slug, position');
    // the research's own records (war_key): one made on the site is read with its person's life and its conflict
    const serviceRecords = await q.query<Row>(`SELECT ${SERVICE_RECORD_COLUMNS.join(', ')} FROM fh.service_record WHERE hidden_at IS NULL AND war_key IS NOT NULL ORDER BY position, id`);
    const serviceSources = await q.query<{ service_record_id: string; source_id: string }>('SELECT service_record_id, source_id FROM fh.service_record_source ORDER BY service_record_id, position');
    const visits = await q.query<Row>(`SELECT ${PLACE_TO_VISIT_COLUMNS.join(', ')} FROM fh.place_to_visit WHERE hidden_at IS NULL ORDER BY position, id`);
    const visitPeople = await q.query<{ place_to_visit_id: string; person_id: string }>('SELECT place_to_visit_id, person_id FROM fh.place_to_visit_person ORDER BY place_to_visit_id, position');
    // Where each person was living, and when: the homes on record that carry a year, and the censuses
    // that counted them somewhere (a census return is a statement of where someone lived that year).
    // A census graded as rejected says nothing. Within a year, in the order the record writes them (the
    // position: a home's place in the `lived` text, a census's in the milestones); a home and a census at
    // one position, the home first; then by id, so that the answer never changes between two reads
    // (tools/build.ts orders homes.json the same way).
    const homeRows = await q.query<{ person_id: string; year: number; end_year: number | null; place_text: string | null; name: string | null; country: string | null; region: string | null; latitude: number | null; longitude: number | null; origin: string | null }>(
      `SELECT e.person_id, e.year, e.end_year, e.place_text, p.name, p.country, p.region, p.latitude, p.longitude, e.origin
         FROM fh.event e LEFT JOIN fh.place p ON p.id = e.place_id
        WHERE e.year IS NOT NULL AND e.hidden_at IS NULL AND e.review = 'approved' AND (e.place_id IS NOT NULL OR e.place_text IS NOT NULL)
          AND ((e.kind = 'residence' AND e.origin <> 'milestone') OR (e.origin = 'milestone' AND e.kind = 'census' AND coalesce(e.grade, '') <> 'rejected'))
        ORDER BY e.person_id, e.year, e.position, CASE WHEN e.origin = 'milestone' THEN 1 ELSE 0 END, e.id`,
    );
    const journeyRows = await q.query<Row>(
      `SELECT j.id, j.title, j.kind, j.from_text, j.to_text, j.depart_date_text, j.depart_year, j.arrive_date_text, j.arrive_year, j.means, j.vessel, j.route, j.summary, j.grade, j.evidence, j.historical_event_id, j.origin,
              a.name AS from_name, a.country AS from_cc, a.region AS from_rg, a.latitude AS from_lat, a.longitude AS from_lon,
              b.name AS to_name, b.country AS to_cc, b.region AS to_rg, b.latitude AS to_lat, b.longitude AS to_lon
         FROM fh.journey j LEFT JOIN fh.place a ON a.id = j.from_place_id LEFT JOIN fh.place b ON b.id = j.to_place_id
        WHERE j.hidden_at IS NULL ORDER BY j.position, j.id`,
    );
    const journeyPeople = journeyRows.length ? await q.query<Row>('SELECT journey_id, person_id, role, age_text, note, grade FROM fh.journey_person ORDER BY journey_id, position') : [];
    const journeyStops = journeyRows.length
      ? await q.query<Row>('SELECT s.journey_id, s.place_text, s.date_text, s.year, s.note, p.name, p.country, p.region, p.latitude, p.longitude FROM fh.journey_stop s LEFT JOIN fh.place p ON p.id = s.place_id ORDER BY s.journey_id, s.seq')
      : [];
    const journeyCites = journeyRows.length ? await q.query<Row>('SELECT journey_id, source_id FROM fh.citation WHERE journey_id IS NOT NULL ORDER BY journey_id, position') : [];
    const journeyMedia = journeyRows.length ? await q.query<Row>('SELECT journey_id, media_id FROM fh.media_journey ORDER BY journey_id, position') : [];
    const journeyVisits = journeyRows.length ? await q.query<Row>('SELECT journey_id, place_to_visit_id FROM fh.journey_place_to_visit ORDER BY journey_id, position') : [];
    const journeyStories = journeyRows.length ? await q.query<Row>('SELECT journey_id, story_slug FROM fh.story_journey ORDER BY journey_id, position') : [];
    const historyRows = await q.query<HistoricalEventRow>(`SELECT ${HISTORICAL_EVENT_COLUMNS.join(', ')} FROM fh.historical_event ORDER BY from_year, id`);
    const branches = await q.query<Row>('SELECT id, label, side, summary, open_questions, rejected_claims, listed FROM fh.branch ORDER BY position, id');
    const docs = await q.query<{ kind: string; id: string; body: unknown }>(`SELECT kind, id, body FROM fh.document WHERE kind IN (${NOTEBOOK_KINDS.map((_k, i) => `$${i + 1}`).join(', ')})`, [...NOTEBOOK_KINDS]);

    // what an approved suggestion created or changed is marked, as the read-time overlay used to mark it
    const viaSuggestion = await q.query<{ table_name: string; row_id: string }>("SELECT DISTINCT table_name, row_id FROM fh.change_log WHERE suggestion_id IS NOT NULL AND undone_at IS NULL AND action <> 'undo' AND table_name IN ('person', 'source')");
    const changedPeople = new Set(viaSuggestion.filter((r) => r.table_name === 'person').map((r) => r.row_id));
    const changedSources = new Set(viaSuggestion.filter((r) => r.table_name === 'source').map((r) => r.row_id));

    const known = new Set(people.map((p) => p.id));
    const isKnown = (id: string) => known.has(id);
    const visibleSource = new Set(sourceRows.map((s) => s.id));
    const visibleMedia = new Map(mediaRows.map((m) => [m.id, m]));

    // each person's pictures in their own order, and their portrait crop
    const mediaOfPerson = new Map<string, { id: string; at: number }[]>();
    const photoOf = new Map<string, string>();
    const chosen = new Set<string>();
    const peopleOfMedia = new Map<string, MediaPersonRow[]>();
    const tags = new Map<string, MediaTag[]>();
    for (const mp of mediaPeople) {
      const m = visibleMedia.get(mp.media_id);
      if (!m) continue;
      if (known.has(mp.person_id)) {
        const region = mp.region_x !== null && mp.region_y !== null && mp.region_w !== null && mp.region_h !== null ? { x: Number(mp.region_x), y: Number(mp.region_y), w: Number(mp.region_w), h: Number(mp.region_h) } : null;
        const tag: MediaTag = { personId: mp.person_id, region, label: mp.label ?? null, order: mp.tag_order ?? null, listed: mp.position >= 0, position: mp.position };
        const had = tags.get(mp.media_id);
        if (had) had.push(tag);
        else tags.set(mp.media_id, [tag]);
      }
      const list = peopleOfMedia.get(mp.media_id);
      if (list) list.push(mp);
      else peopleOfMedia.set(mp.media_id, [mp]);
      if (mp.position >= 0) {
        const mine = mediaOfPerson.get(mp.person_id);
        const entry = { id: mp.media_id, at: mp.person_position };
        if (mine) mine.push(entry);
        else mediaOfPerson.set(mp.person_id, [entry]);
      }
      // the portrait a person chose for themselves (once approved) comes before the research's
      if (mp.is_profile_picture && m.avatar_s3_key && (m.origin === 'self' || !chosen.has(mp.person_id))) {
        photoOf.set(mp.person_id, mediaFileOf(m.avatar_s3_key));
        if (m.origin === 'self') chosen.add(mp.person_id);
      }
    }
    const mediaOfMap = new Map<string, string[]>();
    for (const [id, list] of mediaOfPerson) mediaOfMap.set(id, list.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)).map((x) => x.id));

    const rows: PeopleRows = {
      people,
      links,
      partnerships: partnerships as PartnershipRow[],
      personCitations: personCites.filter((c) => visibleSource.has(c.source_id)).map((c) => ({ person_id: c.person_id, number: numberOfSource(c.source_id) })),
      mediaOf: mediaOfMap,
      photoOf,
      hiddenFields: hidden,
      changedBySuggestion: changedPeople,
      names,
    };
    const peopleOut = assemblePeople(rows, { heavy: false });
    // the dates line follows a birth, a death or the living flag changed on the site (core/lifespan.ts)
    peopleOut.forEach((p, i) => {
      const fields = hiddenOf(hidden, p.id);
      if (fields.has('years')) return;
      // with a date hidden the line says only what the other one gives
      const years = fields.has('born') || fields.has('died') ? lifespanOf({ born: p.born?.d, died: p.died?.d, living: p.living === 1 }) : siteYears(p, marksOf(people[i].site_fields));
      if (years !== undefined) p.years = years;
    });
    // A step-parent of the research's is one by a marriage to a parent (`via`), and a relation may be through someone
    // (`relVia`): neither names a person who is hidden, nor a marriage or a parent that is. (As core/viewer.ts has it.)
    const hiddenPairs = new Set(allPartnerships.filter((s) => !partnershipShown(hidden, s)).map((s) => s.id));
    const recorded = new Set(links.filter((l) => l.origin === 'site').map((l) => `${l.child_id} ${l.parent_id}`));
    for (const p of peopleOut) {
      if (p.steps) {
        const steps = p.steps.flatMap((s) => {
          if (!s.via || (isKnown(s.via) && !hides(hidden, p.id, 'parents') && !hiddenPairs.has(partnershipIdOf(s.id, s.via)))) return [s];
          // one recorded on the site is a link of its own, whoever they married
          const { via: _via, ...own } = s;
          return recorded.has(`${p.id} ${s.id}`) ? [own] : [];
        });
        if (steps.length) p.steps = steps;
        else delete p.steps;
      }
      if (p.relVia && (!isKnown(p.relVia) || hiddenPairs.has(partnershipIdOf(p.id, p.relVia)))) delete p.relVia;
    }
    // what someone is to the root children, where only a hidden link says so
    if ([...hidden.values()].some((f) => f.has('spouses') || PARENT_FIELDS.some((k) => f.has(k)))) {
      const roots = peopleOut.filter((p) => p.gen === 0).map((p) => p.id);
      const before = joinedTo(roots, links, allPartnerships);
      const now = joinedTo(roots, links.filter((l) => linkShown(hidden, l)), partnerships);
      for (const p of peopleOut) if (before.has(p.id) && !now.has(p.id)) forgetPlace(p);
    }
    // a home hidden on its own is not in the line of homes either
    const hiddenHomes = new Set((await q.query<{ id: string }>("SELECT id FROM fh.event WHERE origin = 'lived' AND hidden_at IS NOT NULL")).map((r) => r.id));
    if (hiddenHomes.size) {
      for (const p of peopleOut) {
        const homes = livedPlaces(p.lived);
        const shown = homes.filter((_h, i) => !hiddenHomes.has(`${p.id}:r${i}`));
        if (shown.length === homes.length) continue;
        if (shown.length) p.lived = shown.join(' → ');
        else delete p.lived;
      }
    }
    // the names in parts (same order as the rows): what the index and the profile say beside the record
    peopleOut.forEach((p, i) => addNameParts(p, people[i]));
    addDerivedBirthSurnames(peopleOut, people, links);
    addUnions(peopleOut, partnerships as PartnershipRow[]);
    markUnconfirmed(peopleOut, await q.query<{ id: string; body: unknown }>('SELECT id, body FROM fh.document WHERE kind = $1', [UNCONFIRMED_KIND]));
    // every name a person goes by is searched: those recorded beside the record's own "also known as" too
    const namesOf = new Map<string, string[]>();
    for (const n of names) {
      if (n.origin === 'record' || n.kind === 'title' || !known.has(n.person_id) || hides(hidden, n.person_id, 'aka')) continue;
      const list = namesOf.get(n.person_id);
      if (!list) namesOf.set(n.person_id, [n.full_text]);
      else if (!list.includes(n.full_text)) list.push(n.full_text);
    }

    const sources: Source[] = sourceRows.map((r) => sourceOf(r, changedSources.has(r.id)));
    const media: Media[] = mediaRows.map((m) => mediaOf(m, peopleOfMedia.get(m.id) ?? [], isKnown));
    const storyPeopleOf = new Map<string, string[]>();
    const storiesOf = new Map<string, string[]>();
    const visibleStory = new Set(storyRows.map((r) => r.slug));
    for (const sp of storyPeople) {
      if (!isKnown(sp.person_id)) continue;
      if (visibleStory.has(sp.story_slug)) {
        const mine = storiesOf.get(sp.person_id);
        if (mine) mine.push(sp.story_slug);
        else storiesOf.set(sp.person_id, [sp.story_slug]);
      }
      // only named in the text or on a card: not part of the chapter's own list of people
      if (sp.in_list === false) continue;
      const list = storyPeopleOf.get(sp.story_slug);
      if (list) list.push(sp.person_id);
      else storyPeopleOf.set(sp.story_slug, [sp.person_id]);
    }
    const stories: Story[] = storyRows.map((s) => storyOf(s, storyPeopleOf.get(s.slug) ?? [], false));
    for (const s of stories) {
      const was = storyMoved.filter((m) => m.moved_to === s.slug).map((m) => m.slug);
      if (was.length) s.was = was;
    }

    const doc = new Map<string, unknown>();
    const docsOf = new Map<string, Map<string, unknown>>();
    for (const d of docs) {
      doc.set(`${d.kind}/${d.id}`, d.body);
      let m = docsOf.get(d.kind);
      if (!m) docsOf.set(d.kind, (m = new Map()));
      m.set(d.id, d.body);
    }
    const inOrder = <T>(kind: string, order: unknown): T[] => {
      const have = docsOf.get(kind) ?? new Map<string, unknown>();
      const ids = Array.isArray(order) ? order.filter((x): x is string => typeof x === 'string') : [];
      const out: T[] = [];
      const seen = new Set<string>();
      for (const id of ids) {
        if (have.has(id) && !seen.has(id)) {
          out.push(have.get(id) as T);
          seen.add(id);
        }
      }
      for (const [id, body] of have) if (!seen.has(id)) out.push(body as T);
      return out;
    };

    const perBranch = new Map<string, number>();
    for (const p of people) if (p.branch_id && !hides(hidden, p.id, 'group')) perBranch.set(p.branch_id, (perBranch.get(p.branch_id) ?? 0) + 1);
    const meta: Meta = { ...((doc.get('meta/site') as Meta | undefined) ?? {}) };
    meta.branches = branches
      .filter((b) => b.listed !== false)
      .map((b) => {
        const out: NonNullable<Meta['branches']>[number] = { id: String(b.id), label: String(b.label) };
        if (b.side !== null) out.side = String(b.side);
        if (b.summary !== null) out.summary = String(b.summary);
        if (Array.isArray(b.open_questions)) out.open = b.open_questions as string[];
        if (Array.isArray(b.rejected_claims)) out.rejected = b.rejected_claims as { claim: string; why: string }[];
        out.count = perBranch.get(String(b.id)) ?? 0;
        return out;
      });
    meta.media = media.length;

    const actionList = doc.get('action-list/main') as (Omit<ActionsData, 'actions'> & { order?: string[] }) | undefined;
    const wallList = doc.get('wall-list/main') as (Omit<WallsData, 'walls'> & { order?: string[] }) | undefined;
    let actions: ActionsData | null = null;
    if (actionList) {
      const { order, ...rest } = actionList;
      actions = { ...rest, resources: Array.isArray(rest.resources) ? rest.resources : [], actions: inOrder('action', order) };
    }
    let walls: WallsData | null = null;
    if (wallList) {
      const { order, ...rest } = wallList;
      walls = { ...rest, walls: inOrder('wall', order) };
    }

    const files = new Map<number, SourceFileBrief[]>();
    const visibleFiles = fileRows.filter((f) => visibleSource.has(f.source_id));
    for (const f of visibleFiles) {
      const n = numberOfSource(f.source_id);
      const brief: SourceFileBrief = { id: f.id, sourceId: f.source_id, bucket: f.bucket, key: f.s3_key, role: f.role, page: f.page_number, contentType: f.content_type, bytes: f.bytes === null ? null : Number(f.bytes), name: f.original_name };
      const list = files.get(n);
      if (list) list.push(brief);
      else files.set(n, [brief]);
    }

    // service by war and places to visit: the records are rows, the rest of each notebook is one page
    const sourcesOfRecord = new Map<string, number[]>();
    for (const c of serviceSources) {
      if (!visibleSource.has(c.source_id)) continue;
      const had = sourcesOfRecord.get(c.service_record_id);
      if (had) had.push(numberOfSource(c.source_id));
      else sourcesOfRecord.set(c.service_record_id, [numberOfSource(c.source_id)]);
    }
    const serviceNotes = doc.get('service/main') as Partial<ServiceData> | undefined;
    let service: ServiceData | null = null;
    if (serviceNotes) {
      service = {
        wars: Array.isArray(serviceNotes.wars) ? serviceNotes.wars : [],
        entries: serviceRecords.map((r) => serviceEntryOf(r, sourcesOfRecord.get(String(r.id)) ?? [])),
        likeness: Array.isArray(serviceNotes?.likeness) ? serviceNotes.likeness : [],
        people: typeof serviceNotes?.people === 'number' ? serviceNotes.people : 0,
        checked: typeof serviceNotes?.checked === 'number' ? serviceNotes.checked : 0,
      };
      if (Array.isArray(serviceNotes?.open)) service.open = serviceNotes.open;
    }
    const peopleOfVisit = new Map<string, string[]>();
    for (const vp of visitPeople) {
      const had = peopleOfVisit.get(vp.place_to_visit_id);
      if (had) had.push(vp.person_id);
      else peopleOfVisit.set(vp.place_to_visit_id, [vp.person_id]);
    }
    const visitNotes = doc.get('visit/main') as Partial<VisitData> | undefined;
    let visit: VisitData | null = null;
    if (visitNotes || visits.length) {
      visit = {
        regions: Array.isArray(visitNotes?.regions) ? visitNotes.regions : [],
        entries: visits.map((r) => visitEntryOf(r, peopleOfVisit.get(String(r.id)) ?? [])),
        graves: Array.isArray(visitNotes?.graves) ? visitNotes.graves : [],
      };
      if (typeof visitNotes?.unplaced === 'number') visit.unplaced = visitNotes.unplaced;
    }

    const homes = new Map<string, Home[]>();
    for (const h of homeRows) {
      if (!isKnown(h.person_id) || hides(hidden, h.person_id, 'lived')) continue;
      // a census says where someone was in its own year, not for how long
      const census = h.origin === 'milestone';
      const home: Home = { year: Number(h.year), endYear: census || h.end_year === null ? null : Number(h.end_year), place: h.name ?? h.place_text ?? '', cc: h.country, rg: h.region, lat: h.latitude === null ? null : Number(h.latitude), lon: h.longitude === null ? null : Number(h.longitude), basis: census ? 'census' : 'home' };
      const had = homes.get(h.person_id);
      if (had) had.push(home);
      else homes.set(h.person_id, [home]);
    }
    // journeys, with only what is itself in the record hanging off them
    const journeyPlace = (name: unknown, written: unknown, cc: unknown, rg: unknown, lat: unknown, lon: unknown): JourneyPlace | null => {
      const text = typeof name === 'string' && name ? name : typeof written === 'string' ? written : '';
      if (!text) return null;
      const place: JourneyPlace = { name: text, cc: typeof cc === 'string' ? cc : '', rg: typeof cc === 'string' && typeof rg === 'string' ? rg : '' };
      if (lat !== null && lat !== undefined && lon !== null && lon !== undefined) {
        place.lat = Number(lat);
        place.lon = Number(lon);
      }
      return place;
    };
    const visibleVisit = new Set(visits.map((v) => String(v.id)));
    const text = (v: unknown): string => (typeof v === 'string' ? v : '');
    const year = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
    const ofJourney = (rows: Row[]): Map<string, Row[]> => {
      const out = new Map<string, Row[]>();
      for (const r of rows) {
        const list = out.get(String(r.journey_id));
        if (list) list.push(r);
        else out.set(String(r.journey_id), [r]);
      }
      return out;
    };
    const [jp, js, jc, jm, jv, jst] = [journeyPeople, journeyStops, journeyCites, journeyMedia, journeyVisits, journeyStories].map(ofJourney);
    const journeys: Journey[] = journeyRows.map((r) => {
      const id = String(r.id);
      return {
        id,
        title: text(r.title),
        kind: text(r.kind) as Journey['kind'],
        from: journeyPlace(r.from_name, r.from_text, r.from_cc, r.from_rg, r.from_lat, r.from_lon),
        to: journeyPlace(r.to_name, r.to_text, r.to_cc, r.to_rg, r.to_lat, r.to_lon),
        depart: { date: text(r.depart_date_text), year: year(r.depart_year) },
        arrive: { date: text(r.arrive_date_text), year: year(r.arrive_year) },
        means: text(r.means) as Journey['means'],
        vessel: text(r.vessel),
        route: text(r.route),
        summary: text(r.summary),
        grade: text(r.grade),
        evidence: text(r.evidence),
        event: text(r.historical_event_id),
        stops: (js.get(id) ?? []).flatMap((s) => {
          const place = journeyPlace(s.name, s.place_text, s.country, s.region, s.latitude, s.longitude);
          return place ? [{ place, date: text(s.date_text), year: year(s.year), note: text(s.note) }] : [];
        }),
        people: (jp.get(id) ?? []).filter((p) => isKnown(String(p.person_id))).map((p) => ({ id: String(p.person_id), role: text(p.role) as Journey['people'][number]['role'], age: text(p.age_text), note: text(p.note), grade: text(p.grade) })),
        src: (jc.get(id) ?? []).filter((c) => visibleSource.has(String(c.source_id))).map((c) => numberOfSource(String(c.source_id))),
        media: (jm.get(id) ?? []).filter((m) => visibleMedia.has(String(m.media_id))).map((m) => String(m.media_id)),
        places_to_visit: (jv.get(id) ?? []).filter((v) => visibleVisit.has(String(v.place_to_visit_id))).map((v) => String(v.place_to_visit_id)),
        stories: (jst.get(id) ?? []).filter((s) => visibleStory.has(String(s.story_slug))).map((s) => String(s.story_slug)),
        origin: text(r.origin),
      };
    });

    for (const list of tags.values()) list.sort((a, b) => (a.order ?? 1e6) - (b.order ?? 1e6) || a.position - b.position || (a.personId < b.personId ? -1 : 1));

    const raw: RawData = {
      meta,
      people: peopleOut,
      sources,
      media,
      stories,
      service,
      visit,
      copies: copiesOf(visibleFiles, (id) => (visibleSource.has(id) ? numberOfSource(id) : undefined)),
      actions,
      walls,
    };
    const timelineCitations: [number, string][] = eventCites.filter((c) => visibleSource.has(c.source_id) && isKnown(c.person_id) && !hides(hidden, c.person_id, 'timeline')).map((c) => [numberOfSource(c.source_id), c.person_id]);
    // The places each chapter's card names: those of its map and of its place cards (fh.story_place follows
    // the text, db/story-writer.ts), else those of the places to visit that concern its people.
    const visitById = new Map((visit?.entries ?? []).map((e) => [e.id, e]));
    const townOfVisit = (e: VisitEntry | undefined): string => (e?.town ? [e.town, e.region || e.country].filter(Boolean).join(', ') : '');
    const placeLinks = await q.query<{ story_slug: string; place_to_visit_id: string | null; name: string | null }>('SELECT sp.story_slug, sp.place_to_visit_id, p.name FROM fh.story_place sp LEFT JOIN fh.place p ON p.id = sp.place_id ORDER BY sp.story_slug, sp.position');
    const placesOfStory = (slug: string): string[] => {
      const own = placeLinks.filter((l) => l.story_slug === slug).map((l) => l.name ?? townOfVisit(visitById.get(String(l.place_to_visit_id))));
      const about = new Set(storyPeople.filter((sp) => sp.story_slug === slug).map((sp) => sp.person_id));
      const names = own.some(Boolean) ? own : (visit?.entries ?? []).map((e) => ({ e, n: e.people.filter((p) => about.has(p.id)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x) => townOfVisit(x.e));
      return [...new Set(names.filter(Boolean))].slice(0, 12);
    };
    // the chapters' texts are read once for what the list says of each, and not kept
    const storyStats = new Map<string, { words: number; places: string[]; cards: string[]; about: string[] }>();
    for (const r of await q.query<Row & { slug: string }>('SELECT slug, body, body_md FROM fh.story WHERE hidden_at IS NULL')) {
      const refs = storyMdRefs(storedMarkdown(r));
      // whom it is about, for which places to visit are its own (`GET /api/visit?order=page`): its list, its cards, its links
      const about = [...new Set([...storyPeople.filter((sp) => sp.story_slug === r.slug && isKnown(sp.person_id)).map((sp) => sp.person_id), ...refs.people])];
      storyStats.set(r.slug, { words: refs.words, places: placesOfStory(r.slug), cards: refs.visits, about });
    }
    return { version, raw, timelineCitations, files, tags, homes, history: historyRows.map(historyOf), storiesOf, journeys, namesOf, storyStats, hidden };
  });
}

/** What a profile adds to the light record: the long texts and the timeline. Null for an unknown or hidden person. */
export async function loadPersonHeavy(q: Queryable, id: string): Promise<Pick<Person, 'evidence' | 'summary' | 'bio' | 'narrative' | 'changes' | 'timeline'> | null> {
  const rows = await q.query<PersonRow>(`SELECT id, ${PERSON_HEAVY_COLUMNS.join(', ')} FROM fh.person WHERE id = $1 AND hidden_at IS NULL`, [id]);
  if (!rows.length) return null;
  const r = rows[0];
  const hidden = await hiddenFieldsOf(q, id);
  const events = await q.query<EventRow>("SELECT id, date_text, text, position FROM fh.event WHERE person_id = $1 AND origin = 'timeline' AND hidden_at IS NULL AND review = 'approved' ORDER BY position", [id]);
  const cites = await q.query<{ event_id: string; source_id: string }>(
    `SELECT c.event_id, c.source_id FROM fh.citation c JOIN fh.event e ON e.id = c.event_id JOIN fh.source s ON s.id = c.source_id
      WHERE e.person_id = $1 AND s.hidden_at IS NULL ORDER BY c.event_id, c.position`,
    [id],
  );
  const out: Pick<Person, 'evidence' | 'summary' | 'bio' | 'narrative' | 'changes' | 'timeline'> = {};
  if (r.evidence !== null && !hidden.has('evidence')) out.evidence = r.evidence;
  if (r.summary !== null && !hidden.has('summary')) out.summary = r.summary;
  if (Array.isArray(r.biography) && !hidden.has('bio')) out.bio = r.biography;
  const story = servedNarrative(r.narrative, r.summary, r.biography, hidden);
  const shown = story === undefined ? '' : withoutUnseen(story, await shownIn(q, [story]));
  if (shown) out.narrative = shown;
  if (r.change_note !== null && !hidden.has('changes')) out.changes = r.change_note;
  if (events.length && !hidden.has('timeline')) {
    out.timeline = events.map((e) => ({ d: e.date_text ?? '', t: e.text ?? '', s: cites.filter((c) => c.event_id === e.id).map((c) => numberOfSource(c.source_id)) }));
  }
  return out;
}

export interface FullRows extends PeopleRows {
  events: EventRow[];
  allCitations: Row[];
  personRows: (PersonRow & { hidden_at: unknown; import_hash: string | null; position: number; site_fields: unknown })[];
}

/**
 * The rows behind some people, everything included (hidden rows too): what a write compares with.
 * Links and partnerships are those in which one of the people is the child or either partner.
 */
export async function loadFullRows(q: Queryable, ids: readonly string[]): Promise<FullRows> {
  const personRows = await selectIn<FullRows['personRows'][number]>(q, `SELECT ${PERSON_COLUMNS.join(', ')}, hidden_at, import_hash, position, site_fields FROM fh.person`, 'id', ids);
  const links = await selectIn<LinkRow>(q, 'SELECT child_id, parent_id, kind, grade, evidence, is_possible, step_timing, via_parent_id, position, step_position, origin FROM fh.parent_link', 'child_id', ids);
  const asA = await selectIn<PartnershipRow>(q, 'SELECT * FROM fh.partnership', 'person_a_id', ids);
  const asB = await selectIn<PartnershipRow>(q, 'SELECT * FROM fh.partnership', 'person_b_id', ids);
  const partnerships = [...new Map([...asA, ...asB].map((s) => [s.id, s])).values()];
  const events = await selectIn<EventRow>(q, 'SELECT * FROM fh.event', 'person_id', ids);
  const personCites = await selectIn<Row>(q, 'SELECT * FROM fh.citation', 'person_id', ids);
  // a citation of one field of the person (citation.field) is not part of the record's `src`
  const recordCites = personCites.filter((c) => c.field === null || c.field === undefined);
  const eventCites = await selectIn<Row>(q, 'SELECT * FROM fh.citation', 'event_id', events.map((e) => e.id));
  const byPosition = (a: Row, b: Row) => Number(a.position) - Number(b.position);
  const names = await selectIn<PersonNameRow>(q, `SELECT ${PERSON_NAME_COLUMNS.join(', ')} FROM fh.person_name`, 'person_id', ids);
  return {
    names,
    people: personRows,
    personRows,
    links,
    partnerships,
    events,
    allCitations: [...personCites, ...eventCites],
    personCitations: recordCites.sort((a, b) => (String(a.person_id) < String(b.person_id) ? -1 : String(a.person_id) > String(b.person_id) ? 1 : byPosition(a, b))).map((c) => ({ person_id: String(c.person_id), number: numberOfSource(String(c.source_id)) })),
    eventCitations: eventCites.sort((a, b) => (String(a.event_id) < String(b.event_id) ? -1 : String(a.event_id) > String(b.event_id) ? 1 : byPosition(a, b))).map((c) => ({ event_id: String(c.event_id), number: numberOfSource(String(c.source_id)) })),
  };
}

/**
 * Whole person records by id, as the database holds them now (pictures left out: they belong to the
 * picture rows). `known` says who else exists, so links to people outside `ids` are kept.
 */
export async function loadPeopleFull(q: Queryable, ids: readonly string[]): Promise<{ people: Map<string, Person>; rows: FullRows }> {
  const rows = await loadFullRows(q, ids);
  const others = new Set<string>();
  for (const l of rows.links) others.add(l.parent_id);
  for (const s of rows.partnerships) {
    others.add(s.person_a_id);
    others.add(s.person_b_id);
  }
  const exist = new Set((await selectIn<{ id: string }>(q, 'SELECT id FROM fh.person', 'id', [...others])).map((r) => r.id));
  const people = assemblePeople(rows, { heavy: true, known: (id) => exist.has(id) });
  return { people: new Map(people.map((p) => [p.id, p])), rows };
}
