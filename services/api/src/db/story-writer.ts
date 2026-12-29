/**
 * Reading and writing a chapter: its row, and the link tables that are kept in step with its text.
 * The text is one markdown document (`body_md`, core/story-md.ts); `body` is its older form, typed
 * blocks, which the research still writes: a row without `body_md` reads as its blocks converted.
 *
 *  - `fh.story_person`: the chapter's own list of people (`in_list` true, in that order), then
 *    everyone a card or a `[[id|…]]` link names who is not in the list (`in_list` false);
 *  - `fh.story_place`: the places to visit its `place` cards point at, then the places on its maps
 *    (shared `fh.place` rows, made when new, with no coordinates: nothing is guessed).
 *
 * The importer and the publishing of a draft both come through here, so a chapter's links never
 * say something its text does not.
 */
import type { ClearableField, StoryDraft, StoryRefs } from '../core/blocks';
import { slugOf } from '../core/blocks';
import type { StoryDiff } from '../core/story-md';
import { blocksToStoryMd, storyDiff, storyMdRefs, storyMdText, storyUnchanged, withMarkdown } from '../core/story-md';
import type { NewSource } from '../core/story-sources';
import { newSourcesOf, planStorySources } from '../core/story-sources';
import type { SuggestionSource } from '../core/suggestions';
import { keepUnseen, shownIn, withoutUnseen } from '../core/unseen';
import type { Story } from '../core/types';
import { PLACE_SPEC } from './people-writer';
import { STORY_COLUMNS, canonical, normalisePlace, placeIdOf, placeName, sha256, storyRow } from './records';
import { currentStorySlug, followTitle, freeSlug } from './story-moves';
import { Plan } from './sync';
import type { TableSpec } from './sync';
import type { Db, Queryable, Row } from './types';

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

/** The link rows a chapter's list of people and what its text refers to call for. */
export function storyLinkRows(slug: string, listed: readonly string[], refs: StoryRefs, known: { person(id: string): boolean; visit(id: string): boolean }): StoryLinks {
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
    const name = placeName(p.name, p.cc, p.rg);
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

/**
 * The version of a chapter: a short hash of its title, dek, kicker, hero, listed people and body as
 * stored, and of its general sources when it has any (so the versions from before there were any
 * stand). A new version of a chapter is written against the one it was read at; when the chapter has
 * another by then, somebody else's text would be lost, and it is refused. It is of the chapter as it is
 * shown: hiding a picture in it, or showing one again, makes another version.
 */
export function storyVersion(c: { title: string; dek?: string | null; kicker?: string | null; hero?: string | null; people: readonly string[]; markdown: string; generalSources?: readonly number[] }): string {
  return sha256(canonical({ title: c.title, dek: c.dek ?? null, kicker: c.kicker ?? null, hero: c.hero ?? null, people: c.people, markdown: c.markdown, ...(c.generalSources?.length ? { generalSources: c.generalSources } : {}) })).slice(0, 16);
}

/** A row's document: `body_md`, or, while that is empty, its blocks converted (so the version does not move when it is filled). */
export const storedMarkdown = (row: Row): string => (typeof row.body_md === 'string' ? row.body_md : blocksToStoryMd(row.body));

/** The numbers in a row's `general_sources`. */
const generalOf = (row: Row | undefined): number[] => (Array.isArray(row?.general_sources) ? row.general_sources.filter((n: unknown): n is number => Number.isInteger(n)) : []);

/** A published chapter: what can be written back, its version, and where it came from. */
export interface Chapter extends StoryDraft {
  slug: string;
  version: string;
  /** `research`: imported from the family's research; `site`: written on the site. */
  origin: 'research' | 'site';
  /** A chapter from the research whose text has been changed on the site. */
  editedOnSite: boolean;
  /** The research has another text since, kept beside the site's (fh.story.body_md_research) for an administrator. */
  researchWaiting: boolean;
}

/** The chapters shown on the site, in their order, without what they show or name that is hidden (core/unseen.ts); with `slug`, that one only. */
export async function loadChapters(q: Queryable, slug?: string): Promise<Chapter[]> {
  const one = slug === undefined ? [] : [slug];
  const rows = await q.query<Row>(`SELECT ${STORY_COLUMNS.join(', ')}, body_md, general_sources, contributed_by, import_hash, site_edited_at, body_md_research IS NOT NULL AS waiting FROM fh.story WHERE hidden_at IS NULL ${one.length ? 'AND slug = $1' : ''} ORDER BY position, slug`, one);
  if (!rows.length) return [];
  const listed = await q.query<{ story_slug: string; person_id: string }>(
    `SELECT sp.story_slug, sp.person_id FROM fh.story_person sp JOIN fh.person p ON p.id = sp.person_id AND p.hidden_at IS NULL
     WHERE (sp.in_list IS NULL OR sp.in_list) ${one.length ? 'AND sp.story_slug = $1' : ''} ORDER BY sp.story_slug, sp.position, sp.person_id`,
    one,
  );
  const shown = await shownIn(q, rows.map(storedMarkdown), { media: rows.map((r) => r.hero) });
  return rows.map((r) => {
    const people = listed.filter((x) => x.story_slug === r.slug).map((x) => x.person_id);
    const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
    const markdown = withoutUnseen(storedMarkdown(r), shown);
    const hero = typeof r.hero === 'string' && shown.media(r.hero) ? text(r.hero) : undefined;
    const generalSources = generalOf(r);
    const chapter: Chapter = {
      slug: String(r.slug),
      title: String(r.title),
      markdown,
      version: storyVersion({ title: String(r.title), dek: text(r.dek), kicker: text(r.kicker), hero, people, markdown, generalSources }),
      origin: r.import_hash === null ? 'site' : 'research',
      editedOnSite: r.import_hash !== null && (r.contributed_by !== null || r.site_edited_at !== null),
      researchWaiting: r.waiting === true,
    };
    for (const [key, value] of [['kicker', r.kicker], ['dek', r.dek], ['branch', r.branch_id], ['side', r.side], ['hero', hero]] as const) if (text(value)) chapter[key] = text(value);
    if (people.length) chapter.people = people;
    if (generalSources.length) chapter.generalSources = generalSources;
    return chapter;
  });
}

/** One chapter, by its address or by one it had before: `slug` in the answer is the current one. */
export async function loadChapter(q: Queryable, slug: string): Promise<Chapter | null> {
  const here = (await loadChapters(q, slug))[0];
  if (here) return here;
  const now = await currentStorySlug(q, slug);
  return now === null || now === slug ? null : ((await loadChapters(q, now))[0] ?? null);
}

export interface StoryReview {
  slug: string;
  /** False: publishing makes a new chapter. */
  replaces: boolean;
  /** The version the draft was written against (an update), and the chapter's now. */
  baseVersion: string | null;
  currentVersion: string | null;
  stale: boolean;
  /** The chapter has a newer text from the research that the site's does not hold (db/importer.ts). */
  researchWaiting: boolean;
  /** The sources that came with the draft: `[^ref]` in `diff` is the one with that `ref`; one the text does not mark is for the story as a whole. */
  newSources: NewSource[];
  diff: StoryDiff;
}

/** What publishing the draft in a suggestion's `proposed` would change, against the chapter as it stands now. */
export async function reviewStory(q: Queryable, proposed: { story: StoryDraft & { body?: unknown }; base?: string; newStory?: boolean }, sources: readonly SuggestionSource[] = []): Promise<StoryReview> {
  const draft = await draftShown(q, proposed.story);
  const isNew = !draft.slug || proposed.newStory === true;
  const wanted = draft.slug ?? slugOf(draft.title);
  const current = isNew ? null : await loadChapter(q, wanted);
  const baseVersion = proposed.base ?? null;
  return {
    slug: isNew && wanted ? await freeSlug(q, wanted) : (current?.slug ?? wanted),
    replaces: current !== null,
    baseVersion,
    currentVersion: current?.version ?? null,
    // (an older draft may not say what it was written against)
    stale: (baseVersion !== null || current !== null) && baseVersion !== (current?.version ?? null),
    researchWaiting: current?.researchWaiting ?? false,
    newSources: newSourcesOf(sources),
    // what the draft leaves unsaid is kept by publishing, so it is compared as kept
    diff: storyDiff(current, current ? { ...current, ...draft } : draft),
  };
}

/** A stored draft without what has been hidden since it was sent. (One sent before the document carries blocks.) */
export async function draftShown<T extends StoryDraft & { body?: unknown }>(q: Queryable, story: T): Promise<StoryDraft> {
  const { hero, ...draft } = withMarkdown(story);
  const shown = await shownIn(q, [draft.markdown], { media: [hero] });
  return { ...draft, markdown: withoutUnseen(draft.markdown, shown), ...(hero !== undefined && (!hero || shown.media(hero)) ? { hero } : {}) };
}

export interface PublishResult {
  slug: string;
  created: boolean;
  missing: string[];
  /** The draft as it was published: its marks numbered, and the sources it draws on as a whole. */
  story: StoryDraft;
}

/**
 * Plans the publishing of a draft inside a transaction: a new chapter (after the others), or new
 * text for the chapter at `sentTo` (or that was there once). When its title changes the chapter is moved
 * to the address the new one makes (db/story-moves.ts), written at once and not only planned: `slug` in
 * the answer is where it is. The link tables follow the document. `body`, the
 * older form, is emptied: it would say what the chapter no longer does. What the chapter shows or names
 * that is hidden stays in it, whatever the draft, whose writer was not told of it, says (core/unseen.ts). `sources`: what came with the
 * draft, which joins the record here (core/story-sources.ts). `sent` is left as it is, so the
 * transaction can be run again.
 */
export async function planPublishStory(q: Queryable, plan: Plan, sent: StoryDraft, sentTo: string, opts: { authorId: string; suggestionId: string | null; at: string; sources: readonly SuggestionSource[] }): Promise<PublishResult> {
  const slug = await followTitle(q, plan, sentTo, sent.title, { at: opts.at, by: opts.authorId, suggestionId: opts.suggestionId });
  const existing = (await q.query<Row>(`SELECT ${STORY_COLUMNS.join(', ')}, body_md, general_sources, hidden_at FROM fh.story WHERE slug = $1`, [slug]))[0];
  const people = new Set((await q.query<{ id: string }>('SELECT id FROM fh.person')).map((r) => r.id));
  const visits = new Set((await q.query<{ id: string }>('SELECT id FROM fh.place_to_visit')).map((r) => r.id));
  const branches = new Set((await q.query<{ id: string }>('SELECT id FROM fh.branch')).map((r) => r.id));
  const cited = await planStorySources(q, plan, sent.markdown, opts.sources, { slug, authorId: opts.authorId, suggestionId: opts.suggestionId, at: opts.at });
  // what is hidden in the chapter as it is stored: the draft does not say it, and does not ask for it to go
  const stored = existing ? storedMarkdown(existing) : '';
  const shown = await shownIn(q, [stored, cited.markdown], { media: [existing?.hero] });
  const markdown = existing ? keepUnseen(stored, cited.markdown, shown) : cited.markdown;
  const heroHidden = typeof existing?.hero === 'string' && existing.hero !== '' && !shown.media(existing.hero);
  const refs = storyMdRefs(markdown);
  if (refs.keys.length) throw new Error('A story to be published marks a source that has no number.');
  // a source the text marks is not also one of the story as a whole
  const had = generalOf(existing);
  const general = [...new Set([...(sent.generalSources ?? had), ...cited.numbers])].filter((n) => !refs.sources.includes(n));
  const { generalSources: _wanted, ...rest } = sent;
  const draft: StoryDraft = { ...rest, markdown: cited.markdown, ...(general.length || had.length ? { generalSources: general } : {}) };
  const story: Story = { slug, title: draft.title };
  if (draft.kicker) story.kicker = draft.kicker;
  if (draft.dek) story.dek = draft.dek;
  if (draft.branch && branches.has(draft.branch)) story.branch = draft.branch;
  if (draft.side) story.side = draft.side;
  if (draft.hero) story.hero = draft.hero;
  const oldPeople = existing ? await q.query<Row>('SELECT story_slug, person_id, position, in_list FROM fh.story_person WHERE story_slug = $1', [slug]) : [];
  const links = storyLinkRows(slug, draft.people ? await withHiddenPeople(q, oldPeople, draft.people) : [], refs, { person: (id) => people.has(id), visit: (id) => visits.has(id) });
  const text = { body_md: markdown, general_sources: general.length ? general : null };
  const written = { ...text, contributed_by: opts.authorId, suggestion_id: opts.suggestionId };

  if (existing) {
    // new text for a chapter that is there: its place in the list stays, and so does what the draft leaves unsaid
    const kept = (k: ClearableField): string | undefined => story[k] ?? (draft.clear?.includes(k) && !(k === 'hero' && heroHidden) ? undefined : ((existing[k] as string | null) ?? undefined));
    const row = storyRow({ ...story, order: Number(existing.position), branch: story.branch ?? (existing.branch_id as string | null) ?? undefined, side: story.side ?? (existing.side as string | null) ?? undefined, kicker: kept('kicker'), dek: kept('dek'), hero: kept('hero') });
    // `site_edited_at` keeps a later import of the research from writing over this text (db/importer.ts)
    plan.update(STORY_SPEC, row, { ...written, site_edited_at: opts.at });
    const { hidden_at: _hidden, ...before } = existing;
    plan.log({ table: 'story', rowId: slug, action: 'update', before, after: { ...row, ...text }, suggestionId: opts.suggestionId });
  } else {
    const last = Number((await q.query<{ n: number | null }>('SELECT max(position) AS n FROM fh.story'))[0]?.n ?? 0);
    const row = storyRow({ ...story, order: last + 1 });
    plan.insert(STORY_SPEC, row, written);
    plan.log({ table: 'story', rowId: slug, action: 'create', before: null, after: { ...row, ...text }, suggestionId: opts.suggestionId });
  }
  if (links.mapPlaces.size) {
    const ids = [...links.mapPlaces.keys()];
    const have = new Set((await q.query<{ id: string }>(`SELECT id FROM fh.place WHERE id IN (${ids.map((_id, i) => `$${i + 1}`).join(', ')})`, ids)).map((r) => r.id));
    for (const [id, p] of links.mapPlaces) if (!have.has(id)) plan.insert(PLACE_SPEC, placeRowOf(id, p));
  }
  const oldPlaces = existing ? await q.query<Row>('SELECT story_slug, target, place_to_visit_id, place_id, position FROM fh.story_place WHERE story_slug = $1', [slug]) : [];
  // The document has no map: the places of the chapter's older map stay while its text still names them.
  const mapped = oldPlaces.filter((r) => r.place_id !== null && !links.mapPlaces.has(String(r.place_id)));
  if (mapped.length) {
    const said = storyMdText(markdown);
    const names = new Map((await q.query<{ id: string; name: string }>(`SELECT id, name FROM fh.place WHERE id IN (${mapped.map((_r, i) => `$${i + 1}`).join(', ')})`, mapped.map((r) => r.place_id))).map((p) => [p.id, p.name]));
    for (const r of mapped.sort((a, b) => Number(a.position) - Number(b.position))) {
      const name = names.get(String(r.place_id));
      if (name && said.includes(name)) links.places.push({ ...r, position: links.places.length });
    }
  }
  // a chapter that replaces another keeps its own list of people unless the draft gives one
  const wantedPeople = existing && !draft.people ? keepListed(oldPeople, links.people) : links.people;
  plan.diff(STORY_PERSON_SPEC, oldPeople, wantedPeople);
  plan.diff(STORY_PLACE_SPEC, oldPlaces, links.places);
  // A journey card ties the chapter to that journey, so the journey's page lists it. The tie is only
  // ever added here: the journey's own list of chapters is an administrator's to shorten.
  const cards = refs.journeys;
  if (cards.length) {
    const journeys = new Set((await q.query<{ id: string }>(`SELECT id FROM fh.journey WHERE id IN (${cards.map((_id, i) => `$${i + 1}`).join(', ')})`, cards)).map((r) => r.id));
    const tied = new Set((await q.query<{ journey_id: string }>('SELECT journey_id FROM fh.story_journey WHERE story_slug = $1', [slug])).map((r) => r.journey_id));
    for (const id of cards) {
      if (!journeys.has(id)) links.missing.push(`journey ${id}`);
      else if (!tied.has(id)) plan.insert(STORY_JOURNEY_SPEC, { story_slug: slug, journey_id: id, position: 100 + tied.size });
      tied.add(id);
    }
  }
  return { slug, created: !existing, missing: links.missing, story: draft };
}

/** A new list of people, with those of the old one who are hidden, each after whom they followed: its writer was not shown them. */
async function withHiddenPeople(q: Queryable, old: readonly Row[], people: readonly string[]): Promise<string[]> {
  const listed = old.filter((r) => r.in_list !== false).sort((a, b) => Number(a.position) - Number(b.position)).map((r) => String(r.person_id));
  const shown = await shownIn(q, [], { people: listed });
  const out = [...people];
  listed.forEach((id, i) => {
    if (!shown.person(id) && !out.includes(id)) out.splice(i ? out.indexOf(listed[i - 1] as string) + 1 || out.length : 0, 0, id);
  });
  return out;
}

/** The old list of people stays the list; whoever the new text names besides them follows. */
function keepListed(old: readonly Row[], fromBlocks: readonly Row[]): Row[] {
  const listed = old.filter((r) => r.in_list !== false).sort((a, b) => Number(a.position) - Number(b.position));
  const out: Row[] = listed.map((r, i) => ({ story_slug: r.story_slug, person_id: r.person_id, position: i, in_list: true }));
  const seen = new Set(out.map((r) => r.person_id));
  for (const r of fromBlocks) if (!seen.has(r.person_id)) out.push({ ...r, position: out.length, in_list: false });
  return out;
}

/** An administrator's own save from the site: the chapter is written at once, with no suggestion. `base`: the version an existing chapter's new text was written against. `sources`: those that come with it. `also`: what goes with it in the same transaction (its new pictures). A save that changes nothing (the same sources sent again) writes nothing. */
export async function publishStoryNow(db: Db, draft: StoryDraft, opts: { adminId: string; nowMs: number; base?: string; sources?: readonly SuggestionSource[]; also?: (q: Queryable, plan: Plan, slug: string) => Promise<void> }): Promise<{ slug: string } | { stale: string | null }> {
  return db.tx(async (q) => {
    let slug = draft.slug ?? slugOf(draft.title);
    let current: Chapter | null = null;
    if (opts.base === undefined) slug = await freeSlug(q, slug);
    else {
      current = await loadChapter(q, slug);
      if (current?.version !== opts.base) return { stale: current?.version ?? null };
      slug = current.slug;
    }
    const plan = new Plan();
    const at = new Date(opts.nowMs).toISOString();
    const { story, slug: address } = await planPublishStory(q, plan, draft, slug, { authorId: opts.adminId, suggestionId: null, at, sources: opts.sources ?? [] });
    await opts.also?.(q, plan, address);
    if (current && storyUnchanged(storyDiff(current, { ...current, ...story }))) return { slug: address };
    await plan.applyIn(q, { actor: { accountId: opts.adminId, kind: 'account', label: opts.adminId }, nowMs: opts.nowMs });
    return { slug: address };
  });
}
