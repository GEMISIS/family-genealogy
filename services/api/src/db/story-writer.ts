/**
 * Writing a chapter: its row, and the two link tables that are kept in step with its blocks.
 *
 *  - `fh.story_person`: the chapter's own list of people (`in_list` true, in that order), then
 *    everyone a card or a `[[id|…]]` link names who is not in the list (`in_list` false);
 *  - `fh.story_place`: the places to visit its `place` cards point at, then the places on its maps
 *    (shared `fh.place` rows, made when new, with no coordinates: nothing is guessed).
 *
 * The importer and the publishing of a draft both come through here, so a chapter's links never
 * say something its blocks do not.
 */
import type { StoryBlock, StoryDraft } from '../core/blocks';
import { storyRefs } from '../core/blocks';
import type { Story } from '../core/types';
import { PLACE_SPEC } from './people-writer';
import { STORY_COLUMNS, normalisePlace, placeIdOf, placeName, storyRow } from './records';
import type { Plan, TableSpec } from './sync';
import type { Queryable, Row } from './types';

export const STORY_SPEC: TableSpec = { table: 'fh.story', key: ['slug'], columns: STORY_COLUMNS };
export const STORY_PERSON_SPEC: TableSpec = { table: 'fh.story_person', key: ['story_slug', 'person_id'], columns: ['story_slug', 'person_id', 'position', 'in_list'] };
export const STORY_JOURNEY_SPEC: TableSpec = { table: 'fh.story_journey', key: ['story_slug', 'journey_id'], columns: ['story_slug', 'journey_id', 'position'] };
export const STORY_PLACE_SPEC: TableSpec = { table: 'fh.story_place', key: ['story_slug', 'target'], columns: ['story_slug', 'target', 'place_to_visit_id', 'place_id', 'position'] };

export interface StoryLinks {
  people: Row[];
  places: Row[];
  /** Place rows the maps need: id → what to insert when the place is new. */
  mapPlaces: Map<string, { name: string; country: string | null; region: string | null }>;
  /** What the blocks point at that does not exist (left out of the link tables; the block itself stays). */
  missing: string[];
}

/** The link rows a chapter's list of people and its blocks call for. */
export function storyLinkRows(slug: string, listed: readonly string[], body: readonly StoryBlock[], known: { person(id: string): boolean; visit(id: string): boolean }): StoryLinks {
  const refs = storyRefs(body);
  const missing: string[] = [];
  const people: Row[] = [];
  const seen = new Set<string>();
  const add = (id: string, inList: boolean) => {
    if (seen.has(id)) return;
    if (!known.person(id)) {
      missing.push(`person ${id}`);
      return;
    }
    seen.add(id);
    people.push({ story_slug: slug, person_id: id, position: people.length, in_list: inList });
  };
  for (const id of listed) add(id, true);
  for (const id of refs.people) add(id, false);

  const places: Row[] = [];
  const targets = new Set<string>();
  for (const id of refs.visits) {
    if (!known.visit(id)) {
      missing.push(`place to visit ${id}`);
      continue;
    }
    if (targets.has(id)) continue;
    targets.add(id);
    places.push({ story_slug: slug, target: id, place_to_visit_id: id, place_id: null, position: places.length });
  }
  const mapPlaces: StoryLinks['mapPlaces'] = new Map();
  for (const p of refs.places) {
    const name = placeName(p.name);
    const id = placeIdOf(name);
    if (!id || targets.has(id)) continue;
    targets.add(id);
    mapPlaces.set(id, { name, country: p.cc ?? null, region: p.rg ?? null });
    places.push({ story_slug: slug, target: id, place_to_visit_id: null, place_id: id, position: places.length });
  }
  return { people, places, mapPlaces, missing };
}

export const placeRowOf = (id: string, p: { name: string; country: string | null; region: string | null }): Row => ({
  id,
  name: p.name,
  normalised_name: normalisePlace(p.name),
  kind: null,
  country: p.country,
  region: p.region,
  latitude: null,
  longitude: null,
  names_then: null,
  parent_place_id: null,
});

export interface PublishResult {
  slug: string;
  created: boolean;
  missing: string[];
}

/**
 * Plans the publishing of a draft inside a transaction: a new chapter (after the others), or new
 * text for the chapter the draft's slug names. The link tables follow the blocks.
 */
export async function planPublishStory(q: Queryable, plan: Plan, draft: StoryDraft, slug: string, opts: { authorId: string; suggestionId: string | null }): Promise<PublishResult> {
  const existing = (await q.query<Row>(`SELECT ${STORY_COLUMNS.join(', ')}, hidden_at FROM fh.story WHERE slug = $1`, [slug]))[0];
  const people = new Set((await q.query<{ id: string }>('SELECT id FROM fh.person')).map((r) => r.id));
  const visits = new Set((await q.query<{ id: string }>('SELECT id FROM fh.place_to_visit')).map((r) => r.id));
  const branches = new Set((await q.query<{ id: string }>('SELECT id FROM fh.branch')).map((r) => r.id));
  const story: Story = { slug, title: draft.title, body: draft.body };
  if (draft.kicker) story.kicker = draft.kicker;
  if (draft.dek) story.dek = draft.dek;
  if (draft.branch && branches.has(draft.branch)) story.branch = draft.branch;
  if (draft.side) story.side = draft.side;
  if (draft.hero) story.hero = draft.hero;
  const links = storyLinkRows(slug, draft.people ?? [], draft.body, { person: (id) => people.has(id), visit: (id) => visits.has(id) });

  if (existing) {
    // new text for a chapter that is there: its place in the list stays, and so does what the draft leaves unsaid
    const row = storyRow({ ...story, order: Number(existing.position), branch: story.branch ?? (existing.branch_id as string | null) ?? undefined, side: story.side ?? (existing.side as string | null) ?? undefined, kicker: story.kicker ?? (existing.kicker as string | null) ?? undefined, dek: story.dek ?? (existing.dek as string | null) ?? undefined, hero: story.hero ?? (existing.hero as string | null) ?? undefined });
    plan.update(STORY_SPEC, row, { contributed_by: opts.authorId, suggestion_id: opts.suggestionId });
    const { hidden_at: _hidden, ...before } = existing;
    plan.log({ table: 'story', rowId: slug, action: 'update', before, after: row, suggestionId: opts.suggestionId });
  } else {
    const last = Number((await q.query<{ n: number | null }>('SELECT max(position) AS n FROM fh.story'))[0]?.n ?? 0);
    const row = storyRow({ ...story, order: last + 1 });
    plan.insert(STORY_SPEC, row, { contributed_by: opts.authorId, suggestion_id: opts.suggestionId });
    plan.log({ table: 'story', rowId: slug, action: 'create', before: null, after: row, suggestionId: opts.suggestionId });
  }
  if (links.mapPlaces.size) {
    const ids = [...links.mapPlaces.keys()];
    const have = new Set((await q.query<{ id: string }>(`SELECT id FROM fh.place WHERE id IN (${ids.map((_id, i) => `$${i + 1}`).join(', ')})`, ids)).map((r) => r.id));
    for (const [id, p] of links.mapPlaces) if (!have.has(id)) plan.insert(PLACE_SPEC, placeRowOf(id, p));
  }
  const oldPeople = existing ? await q.query<Row>('SELECT story_slug, person_id, position, in_list FROM fh.story_person WHERE story_slug = $1', [slug]) : [];
  const oldPlaces = existing ? await q.query<Row>('SELECT story_slug, target, place_to_visit_id, place_id, position FROM fh.story_place WHERE story_slug = $1', [slug]) : [];
  // a chapter that replaces another keeps its own list of people unless the draft gives one
  const wantedPeople = existing && !draft.people ? keepListed(oldPeople, links.people) : links.people;
  plan.diff(STORY_PERSON_SPEC, oldPeople, wantedPeople);
  plan.diff(STORY_PLACE_SPEC, oldPlaces, links.places);
  // A journey card ties the chapter to that journey, so the journey's page lists it. The tie is only
  // ever added here: the journey's own list of chapters is an administrator's to shorten.
  const cards = storyRefs(draft.body).journeys;
  if (cards.length) {
    const journeys = new Set((await q.query<{ id: string }>(`SELECT id FROM fh.journey WHERE id IN (${cards.map((_id, i) => `$${i + 1}`).join(', ')})`, cards)).map((r) => r.id));
    const tied = new Set((await q.query<{ journey_id: string }>('SELECT journey_id FROM fh.story_journey WHERE story_slug = $1', [slug])).map((r) => r.journey_id));
    for (const id of cards) {
      if (!journeys.has(id)) links.missing.push(`journey ${id}`);
      else if (!tied.has(id)) plan.insert(STORY_JOURNEY_SPEC, { story_slug: slug, journey_id: id, position: 100 + tied.size });
      tied.add(id);
    }
  }
  return { slug, created: !existing, missing: links.missing };
}

/** The old list of people stays the list; whoever the new blocks name besides them follows. */
function keepListed(old: readonly Row[], fromBlocks: readonly Row[]): Row[] {
  const listed = old.filter((r) => r.in_list !== false).sort((a, b) => Number(a.position) - Number(b.position));
  const out: Row[] = listed.map((r, i) => ({ story_slug: r.story_slug, person_id: r.person_id, position: i, in_list: true }));
  const seen = new Set(out.map((r) => r.person_id));
  for (const r of fromBlocks) if (!seen.has(r.person_id)) out.push({ ...r, position: out.length, in_list: false });
  return out;
}
