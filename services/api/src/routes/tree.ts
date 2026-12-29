/** The read side: meta, index, people, search, tree, relationship, sources and their saved copies, media, stories, places, service, places to see, research scope. */
import { copyDelivery, copyPath, isCopyKind } from '../core/copies';
import { fileDelivery } from '../core/admin';
import { battleDetail, conflictDetail, conflictList, enslavedDetail, enslavedSearch, namesOf, restingOn } from '../core/facts';
import { personPage } from '../core/person-page';
import type { JourneyFilter } from '../core/journeys';
import { JOURNEY_KINDS, journeyArcs, journeyDetail, journeysIn, listJourneys } from '../core/journeys';
import { GROUNDS_DEFAULT_LIMIT, JOURNEYS_DEFAULT_LIMIT, JOURNEYS_MAX_LIMIT, VISIT_DEFAULT_LIMIT, VISIT_MAX_IDS, VISIT_MAX_LIMIT, isSection, journeyPage, visitGrounds, visitListing, visitSearch, visitsAsked } from '../core/lookup';
import type { VisitAsk } from '../core/lookup';
import { lifeOf, linkEvidence } from '../core/life';
import { SHAPE } from '../core/parts';
import { relativeView, viewerOf } from '../core/relative';
import { positionOf } from '../core/slugs';
import type { PersonBrief, Snapshot } from '../core/snapshot';
import { MEDIA_NAME_RE, SOURCES_DEFAULT_LIMIT, SOURCES_MAX_LIMIT, briefById, markedTags, searchSources, storyView } from '../core/snapshot';
import type { StoryView } from '../core/snapshot';
import { CLEARABLE, StoryDraftError, slugOf } from '../core/blocks';
import { storyDiff, storyUnchanged, validateStoryDraft } from '../core/story-md';
import { OWN_PAGE_ONLY, actorOf, holdersAmong, isConfirmed } from '../core/hand';
import { OTHERS_CHANGES_PER_DAY } from '../core/profile-changes';
import { allowToday } from '../core/rate';
import { SuggestionError, storyContext, storySources, validateSuggestionInput } from '../core/suggestions';
import { planKeepPicture } from '../core/profile-life';
import { readStoryPictures } from '../core/story-pictures';
import { TagError, validateReplaceBody, validateTagBody } from '../core/tags';
import { aliveByDecade, eras, timesAt } from '../core/times';
import type { Relation, SearchParams } from '../core/tree';
import { SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT, TREE_MAX_DOWN, TREE_MAX_UP, birthEvents, birthplaces, relationship, search, subtree, surnameCounts } from '../core/tree';
import { intParam, isId } from '../core/validate';
import type { Meta, SessionUser } from '../core/types';
import { closeFamily, defaultView, firstThatFit, personViews, tieBetween, whoIsWho } from '../core/viewer';
import { linkShown, partnershipShown } from '../db/hidden';
import type { Chapter } from '../db/story-writer';
import { loadChapter, publishStoryNow } from '../db/story-writer';
import { selectIn } from '../db/sync';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import { MAX_LONG_BODY_BYTES, error, json, readJsonBody } from '../http';
import { etagMatches, kept, recordFor, shortHash, viewOf, viewTag } from './record';
import { answering } from './suggestions';
import type { Route } from './types';
import { signedIn } from './types';

const TOKEN_RE = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_QUERY_CHARS = 200;

/** A short identifier-like filter value, or undefined when absent. Null when present but malformed. */
function filter(v: string | undefined): string | undefined | null {
  if (v === undefined || v === '') return undefined;
  return TOKEN_RE.test(v) ? v : null;
}

/** One page of the places to visit (core/lookup.ts): the parameters are read and checked here. */
function visitPageOf(req: HttpReq, user: SessionUser, snap: Snapshot): HttpRes {
  const q = req.query;
  if ((q.q ?? '').length > MAX_QUERY_CHARS) return badRequest('The search text is too long.');
  if (q.order !== undefined && q.order !== 'page') return badRequest('order must be page.');
  const rg = filter(q.rg);
  if (rg === null) return badRequest('A filter value is not valid.');
  if (q.person !== undefined && q.person !== '' && (!isId(q.person) || !snap.index.pos.has(q.person))) return noSuchPerson();
  const kinds = q.rel === undefined ? ['names', 'unit', 'context'] : q.rel.split(',').filter(Boolean);
  if (kinds.some((k) => !['names', 'unit', 'context'].includes(k))) return badRequest('rel: names, unit or context, separated by commas.');
  const first = q.first === undefined || q.first === '' ? [] : idList(q.first, VISIT_MAX_IDS);
  if (!first) return badRequest(`first: up to ${VISIT_MAX_IDS} ids, separated by commas.`);
  if (q.graves !== undefined && !isSection(q.graves)) return badRequest('graves: the id of a section of the page.');
  const ask: VisitAsk = {
    q: (q.q ?? '').trim(), rg: rg ?? '', person: q.person ?? '', first,
    shown: { names: kinds.includes('names'), unit: kinds.includes('unit'), context: kinds.includes('context') },
    ...(q.cast === '0' ? { bare: true } : {}),
    offset: intParam(q.offset, 0, 0, 999_999_999),
    limit: intParam(q.limit, q.graves === undefined ? VISIT_DEFAULT_LIMIT : GROUNDS_DEFAULT_LIMIT, 1, VISIT_MAX_LIMIT),
  };
  const { as, me } = viewOf(req, snap, user);
  const key = shortHash(JSON.stringify([ask, q.order ?? '', q.graves ?? '']));
  return kept(req, viewTag(snap, `visitpage-${key}`, as), () =>
    JSON.stringify({ rev: snap.rev, as, ...(q.graves !== undefined ? visitGrounds(snap, ask, q.graves) : q.order ? visitListing(snap, ask, me) : visitSearch(snap, ask, me)) }),
  );
}

/** A list of ids separated by commas, each once. Null when one of them is no id, or there are more than `most`. */
function idList(v: string, most: number): string[] | null {
  const ids = [...new Set(v.split(',').map((w) => w.trim()).filter(Boolean))];
  return ids.length <= most && ids.every(isId) ? ids : null;
}

function flag(v: string | undefined): boolean {
  return v === '1' || v === 'true';
}

const badRequest = (message: string): HttpRes => error(400, 'bad_request', message);

/**
 * One part of a long list (`?part=N`, core/parts.ts), with an ETag of its own. `rev` is the newest record
 * the asker has seen: an instance still holding an older one reads again first, so that the parts of one
 * reading agree although several instances answer them.
 */
async function onePart(req: HttpReq, deps: AppDeps, list: keyof Snapshot['parts']): Promise<HttpRes> {
  const { part = '', rev = '0' } = req.query;
  if (!/^\d{1,6}$/.test(part) || !/^\d{1,12}$/.test(rev)) return badRequest('part and rev are whole numbers, and parts are counted from 0.');
  const snap = await recordFor(req, deps);
  const n = Number(part);
  const parts = snap.parts[list];
  if (n >= parts.count) return error(404, 'not_found', `There is no part ${n}: this list has ${parts.count}, counted from 0.`);
  return kept(req, `k${SHAPE}-${snap.etag}-${list}-${n}`, () => parts.body(n) as string);
}

const noSuchPicture = (): HttpRes => error(404, 'not_found', 'That picture is not in the record.');
/** Picture ids are made from file names and can be longer than other ids. */
const isMediaId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,200}$/.test(v);
/** Ids of conflicts, sides, battles and records: letters, digits, hyphens, and colons or tildes in those the family's own research adds. */
const isRecordId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_:~.-]{1,200}$/.test(v);

/** A chapter as `GET /api/stories/:slug` answers it, read from its row. */
async function chapterView(deps: AppDeps, slug: string): Promise<StoryView | null> {
  const chapter = await loadChapter(deps.db, slug);
  if (!chapter) return null;
  const snap = await deps.tree.get();
  return storyView(snap, { ...chapter, order: snap.storyBySlug.get(slug)?.order });
}

/**
 * `POST /api/stories` (`current` null) and `PUT /api/stories/:slug`. An administrator's is written at
 * once (with its change-log entry); a member's is the same waiting suggestion the assistant tools
 * make. A new version names the `version` it was written against (409 `changed_since` when the
 * chapter has another by now). A field left out stays as it is; an empty `kicker`, `dek` or `hero`
 * clears it. New pictures come with it as `upload:<upload id>` and `pictures` (core/story-pictures.ts),
 * new sources as `sources`, marked `[^ref]` (core/story-sources.ts); `generalSources` is the whole list
 * of the record's sources the story draws on without marking them.
 */
async function saveStory(deps: AppDeps, user: SessionUser, body: Record<string, unknown>, current: Chapter | null): Promise<HttpRes> {
  const stale = (now: string | null) => json(409, { error: 'changed_since', message: 'The story has changed since you opened it. Read it again and make the change to what it says now.', currentVersion: now });
  if (current && typeof body.version !== 'string') return badRequest('version: the version of the story you are changing.');
  if (current && body.version !== current.version) return stale(current.version);
  if (typeof body.markdown !== 'string') return badRequest('markdown: the text of the story.');
  const fields = Object.fromEntries(['title', 'kicker', 'dek', 'hero', 'people'].filter((k) => body[k] !== undefined && body[k] !== null && body[k] !== '').map((k) => [k, body[k]]));
  const clear = current ? CLEARABLE.filter((k) => (body[k] === '' || body[k] === null) && current[k]) : [];
  const snap = await deps.tree.get();
  const sources = storySources(body.sources);
  const pictures = await readStoryPictures(user.isAdmin ? deps : { ...deps, asks: (people) => holdersAmong(deps.db, user, people) }, user, snap, { markdown: body.markdown, hero: fields.hero, pictures: body.pictures });
  const story = { ...(current ? { title: current.title, slug: current.slug } : {}), ...fields, ...(pictures.hero !== undefined ? { hero: pictures.hero } : {}), ...(clear.length ? { clear } : {}), ...(body.generalSources !== undefined ? { generalSources: body.generalSources } : {}), markdown: pictures.markdown };
  let draft;
  try {
    draft = validateStoryDraft(story, storyContext(snap, pictures.ids, sources));
  } catch (e) {
    if (e instanceof StoryDraftError) return error(400, 'invalid_story', e.message);
    throw e;
  }

  const hand = !user.isAdmin && deps.config.memberChanges !== 'approve-first';
  if (!isConfirmed(user)) return error(403, 'link_unconfirmed', OWN_PAGE_ONLY);
  if (!user.isAdmin) {
    const sent = { kind: 'story', summary: body.summary, sources: body.sources, ...(current ? { base: current.version } : { newStory: true }) };
    // looked at before the pictures are taken in, which uses the uploads up
    validateSuggestionInput({ ...sent, story });
  }
  if (!user.isAdmin && !hand) {
    const kept = await pictures.store();
    try {
      const suggestion = await deps.suggestions.create(user, { kind: 'story', summary: body.summary, sources: body.sources, ...(current ? { base: current.version } : { newStory: true }), story: { ...story, markdown: kept.markdown, ...(kept.hero !== undefined ? { hero: kept.hero } : {}) } }, { via: 'web', pictures: kept.pictures });
      return json(200, { published: false, suggestion });
    } catch (e) {
      await pictures.drop();
      throw e;
    }
  }
  if (!draft.slug && !slugOf(draft.title)) return error(400, 'invalid_story', 'The title has no letters or digits to make an address from.');
  if (current && !sources.length && storyUnchanged(storyDiff(current, { ...current, ...draft }))) return json(200, { published: true, story: await chapterView(deps, current.slug) });
  if (hand && !(await allowToday(deps.kv, user.sub, 'profile-others', OTHERS_CHANGES_PER_DAY, deps.now()))) return error(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
  const kept = await pictures.store();
  draft.markdown = kept.markdown;
  if (typeof kept.hero === 'string') draft.hero = kept.hero;
  const nowMs = deps.now();
  let done: Awaited<ReturnType<typeof publishStoryNow>> | null = null;
  try {
    done = await publishStoryNow(deps.db, draft, {
      actor: actorOf(user),
      nowMs,
      ...(current ? { base: current.version } : {}),
      sources,
      also: async (q, plan, slug) => {
        for (const p of kept.pictures) await planKeepPicture(q, plan, p.id, { at: new Date(nowMs).toISOString(), suggestionId: null, about: { story: slug } });
      },
    });
  } finally {
    if (!done || 'stale' in done) await pictures.drop();
  }
  if ('stale' in done) return stale(done.stale);
  deps.tree.invalidate();
  // whoever in its new pictures has an account is asked about their name on them
  await deps.profileEdits.askInPicture(user, kept.asks);
  deps.log('story_saved', { created: !current, pictures: kept.pictures.length, sources: sources.length });
  return json(200, { published: true, story: await chapterView(deps, done.slug) });
}

/** Runs a tag request, turning its refusals into the API's error shape. */
async function tagging(run: () => Promise<HttpRes>): Promise<HttpRes> {
  try {
    return await run();
  } catch (e) {
    if ((e instanceof TagError || e instanceof SuggestionError) && e.extra) return json(e.status, { error: e.code, message: e.message, ...e.extra });
    if (e instanceof TagError || e instanceof SuggestionError) return error(e.status, e.code, e.message);
    throw e;
  }
}
/** What a tag request answers: the picture as it is now, and whether the change shows already. */
const tagAnswer = (out: { applied: boolean; suggestionId?: string; personId?: string; person?: PersonBrief | null; rev?: number; view: object }): HttpRes =>
  json(out.applied ? 200 : 202, { applied: out.applied, ...(out.rev === undefined ? {} : { rev: out.rev }), ...(out.suggestionId ? { suggestionId: out.suggestionId } : {}), ...(out.personId ? { personId: out.personId, ...(out.person ? { person: out.person } : {}) } : {}), ...out.view });
/** A tag answer, with the person it made (`person`: a small record of them) when it made one, and the record's version once it was changed: what the page asks for next is then read from no older one. */
const withPerson = async (deps: { tree: { get(): Promise<Snapshot> } }, out: { applied: boolean; suggestionId?: string; personId?: string; view: object }) => {
  if (!out.applied) return { ...out, person: null };
  const snap = await deps.tree.get();
  return { ...out, person: out.personId ? briefById(snap, out.personId) : null, rev: snap.rev };
};
const noSuchPerson = (): HttpRes => error(404, 'not_found', 'That person is not in the record.');

export const treeRoutes: Route[] = [
  // what the site is called and how big the record is; shortName is the data's own, else the deployment's
  // with who is asking, the people at its centre and whether it has possible parents: what a page needs before it asks for anyone
  signedIn('GET', '/api/meta', async ({ req, user, deps }) => {
    const snap = await recordFor(req, deps);
    const whole = snap.meta;
    // the branches' research notes (summary, open questions, claims set aside) are not sent: no page reads
    // them, and they are most of the size. The assistant tools read them from the record itself.
    const meta: Meta = { ...whole, branches: whole.branches?.map(({ summary: _summary, open: _open, rejected: _rejected, ...branch }) => branch), rev: snap.rev, as: defaultView(snap, user.personId), ...whoIsWho(snap, user.personId), ...(deps.config.memberChanges === 'approve-first' ? { approveFirst: true as const } : {}) };
    const named = meta.shortName || !deps.config.siteShortName ? meta : { ...meta, shortName: deps.config.siteShortName };
    return json(200, deps.config.siteCredit ? { ...named, credit: deps.config.siteCredit } : named);
  }),

  signedIn('GET', '/api/index', async ({ req, deps }) => {
    if (req.query.part !== undefined) return onePart(req, deps, 'index');
    const snap = await deps.tree.get();
    const headers = { etag: `"${snap.etag}"`, 'cache-control': 'private, no-cache' };
    if (etagMatches(req, snap.etag)) return { status: 304, headers };
    return {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...headers },
      body: snap.indexBody(),
    };
  }),

  // the surnames of the index, current and at birth, each person counted once per surname
  signedIn('GET', '/api/surnames', async ({ deps }) => json(200, surnameCounts((await deps.tree.get()).index))),

  // `:id` may be the word of the person's address. Beside the page: `cast`, the people its Family part and `tie`
  // name, and `tie`, how the person is tied to whoever is looking (`as`).
  signedIn('GET', '/api/people/:id', async ({ req, params, user, deps }) => {
    const snap = await recordFor(req, deps);
    const at = positionOf(snap.index, params.id);
    if (at === undefined) return noSuchPerson();
    const { as, me } = viewOf(req, snap, user);
    const page = await personPage(deps, user, snap.index.people[at].id);
    if (!page) return noSuchPerson();
    const tied = as === null ? null : tieBetween(snap.index, at, snap.index.pos.get(as) as number);
    return json(200, { ...page, rev: snap.rev, as, cast: personViews(snap, [...closeFamily(snap.index, at), ...(tied?.people ?? [])], me), tie: tied?.tie ?? null });
  }),

  // A life over time: the dated facts, homes and pictures of one person in year order, each with its
  // place (and coordinates where the place has them). Undated things are listed apart, never at a guessed year.
  signedIn('GET', '/api/people/:id/life', async ({ params, user, deps }) => {
    if (!isId(params.id)) return noSuchPerson();
    const snap = await deps.tree.get();
    if (!snap.index.pos.has(params.id)) return noSuchPerson();
    const life = await lifeOf(deps.db, snap, params.id, { sub: user.sub, isAdmin: user.isAdmin });
    return life ? json(200, life) : noSuchPerson();
  }),

  // Every name a person goes by: birth and married names, spellings in records, nicknames, titles.
  signedIn('GET', '/api/people/:id/names', async ({ params, deps }) => {
    const snap = await deps.tree.get();
    if (!isId(params.id) || !snap.index.pos.has(params.id)) return noSuchPerson();
    const l = snap.index.light[snap.index.pos.get(params.id) as number];
    return json(200, { person: { id: l.id, name: l.name, prefix: l.prefix ?? '', suffix: l.suffix ?? '' }, names: await namesOf(deps.db, snap, params.id) });
  }),

  // Wars, their sides and battles, and who of the family served on which side.
  signedIn('GET', '/api/conflicts', async ({ deps }) => json(200, { conflicts: await conflictList(deps.db, await deps.tree.get()) })),
  signedIn('GET', '/api/conflicts/:id', async ({ params, deps }) => {
    const found = isRecordId(params.id) ? await conflictDetail(deps.db, await deps.tree.get(), params.id) : null;
    return found ? json(200, found) : error(404, 'not_found', 'That conflict is not in the record.');
  }),
  signedIn('GET', '/api/battles/:id', async ({ params, deps }) => {
    const found = isRecordId(params.id) ? await battleDetail(deps.db, await deps.tree.get(), params.id) : null;
    return found ? json(200, found) : error(404, 'not_found', 'That battle is not in the record.');
  }),

  // The people a family enslaved, as the records name or describe them: search by name, place and holder.
  signedIn('GET', '/api/enslaved', async ({ req, deps }) => {
    const q = req.query;
    if ((q.q ?? '').length > MAX_QUERY_CHARS || (q.place ?? '').length > MAX_QUERY_CHARS) return badRequest('The search text is too long.');
    const snap = await deps.tree.get();
    if (q.holder !== undefined && q.holder !== '' && (!isId(q.holder) || !snap.index.pos.has(q.holder))) return noSuchPerson();
    if (q.person !== undefined && q.person !== '' && (!isId(q.person) || !snap.index.pos.has(q.person))) return noSuchPerson();
    return json(200, await enslavedSearch(deps.db, snap, { q: q.q, place: q.place, holder: q.holder || undefined, person: q.person || undefined, limit: intParam(q.limit, 50, 1, 200), offset: intParam(q.offset, 0, 0, 10_000_000) }));
  }),
  signedIn('GET', '/api/enslaved/:id', async ({ params, deps }) => {
    const found = isRecordId(params.id) ? await enslavedDetail(deps.db, await deps.tree.get(), params.id) : null;
    return found ? json(200, found) : error(404, 'not_found', 'That record is not here.');
  }),

  // The evidence for each family link of one person: the sources cited directly against the parent
  // link or the partnership (an empty list is "no source yet").
  signedIn('GET', '/api/people/:id/links', async ({ params, deps }) => {
    if (!isId(params.id)) return noSuchPerson();
    const snap = await deps.tree.get();
    if (!snap.index.pos.has(params.id)) return noSuchPerson();
    return json(200, await linkEvidence(deps.db, snap, params.id));
  }),

  // `side`, `ancestorsOnly` and the nearest-generation order count from the signed-in member's own person,
  // as the pages do (or from `as`); with no person of theirs in the record, from the root children.
  signedIn('GET', '/api/search', async ({ req, user, deps }) => {
    const q = req.query;
    if ((q.q ?? '').length > MAX_QUERY_CHARS) return badRequest('The search text is too long.');
    const group = filter(q.group);
    const status = filter(q.status);
    const side = filter(q.side);
    const country = filter(q.country);
    const region = filter(q.region);
    if (group === null || status === null || side === null || country === null || region === null) return badRequest('A filter value is not valid.');
    if (q.relation !== undefined && q.relation !== '' && !['ancestors', 'descendants', 'both'].includes(q.relation)) {
      return badRequest('relation must be ancestors, descendants or both.');
    }
    if (q.order !== undefined && q.order !== '' && !['gen', 'name', 'born'].includes(q.order)) {
      return badRequest('order must be gen, name or born.');
    }
    const snap = await recordFor(req, deps);
    const { as, me } = viewOf(req, snap, user);
    const params: SearchParams = {
      q: q.q,
      group,
      status,
      side,
      country,
      region,
      photo: flag(q.photo),
      ancestorsOnly: flag(q.ancestorsOnly),
      order: (q.order || 'gen') as SearchParams['order'],
      from: (q.as ? me : viewerOf(snap, user.personId)) ?? undefined,
      limit: intParam(q.limit, SEARCH_DEFAULT_LIMIT, 1, SEARCH_MAX_LIMIT),
      offset: intParam(q.offset, 0, 0, 10_000_000),
    };
    if (q.within !== undefined && q.within !== '') {
      if (!isId(q.within) || !snap.index.pos.has(q.within)) return noSuchPerson();
      params.within = q.within;
      params.relation = (q.relation || 'both') as Relation;
    }
    const { total, people } = search(snap.index, params);
    return json(200, { total, rev: snap.rev, as, people: personViews(snap, people.map((p) => snap.index.pos.get(p.id) as number), me) });
  }),

  signedIn('GET', '/api/tree', async ({ req, deps }) => {
    const q = req.query;
    const snap = await deps.tree.get();
    if (!isId(q.root) || !snap.index.pos.has(q.root)) return noSuchPerson();
    const result = subtree(snap.index, q.root, intParam(q.up, 4, 0, TREE_MAX_UP), intParam(q.down, 0, 0, TREE_MAX_DOWN), { leads: flag(q.leads) });
    return result ? json(200, result) : noSuchPerson();
  }),

  // Everyone as seen from one starting person: generation, relationship words, side, and whether the
  // link is proven. `from` defaults to the caller's own person. Worked out once per starting person
  // and kept until the record changes; the ETag lets the browser keep its copy.
  signedIn('GET', '/api/tree/relative', async ({ req, user, deps }) => {
    const snap = await deps.tree.get();
    const from = req.query.from === undefined || req.query.from === '' ? user.personId : req.query.from;
    if (from === null) return error(400, 'from_required', 'Say whose family to show: your account is not linked to a person.');
    if (!isId(from)) return noSuchPerson();
    const view = relativeView(snap, from);
    if (!view) return noSuchPerson();
    const headers = { etag: `"${view.etag}"`, 'cache-control': 'private, no-cache' };
    if (etagMatches(req, view.etag)) return { status: 304, headers };
    return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...headers }, body: view.body };
  }),

  // What `a` is to `b`. `tie` draws it, `b` being the one it is counted from; a link that holds only through a
  // possible parent has no `label` (nor `path`): its words are in `possible`.
  signedIn('GET', '/api/relationship', async ({ req, user, deps }) => {
    const { a, b } = req.query;
    const snap = await recordFor(req, deps);
    const { pos } = snap.index;
    if (!isId(a) || !isId(b) || !pos.has(a) || !pos.has(b)) return noSuchPerson();
    const { as, me } = viewOf(req, snap, user);
    const found = relationship(snap.index, a, b);
    const [ia, ib] = [pos.get(a) as number, pos.get(b) as number];
    const tied = tieBetween(snap.index, ia, ib);
    const named = [ia, ib, ...(tied?.people ?? []), ...(found.path ?? []).map((id) => pos.get(id) as number)];
    return json(200, { ...found, ...(tied && found.label === null ? { possible: tied.words } : {}), rev: snap.rev, as, tie: tied?.tie ?? null, people: personViews(snap, named, me) });
  }),

  signedIn('GET', '/api/sources', async ({ req, deps }) => {
    const q = req.query;
    if ((q.q ?? '').length > MAX_QUERY_CHARS) return badRequest('The search text is too long.');
    const kind = filter(q.kind);
    if (kind === null) return badRequest('A filter value is not valid.');
    const snap = await deps.tree.get();
    return json(
      200,
      searchSources(snap, {
        q: q.q,
        kind,
        opened: flag(q.opened),
        limit: intParam(q.limit, SOURCES_DEFAULT_LIMIT, 1, SOURCES_MAX_LIMIT),
        offset: intParam(q.offset, 0, 0, 10_000_000),
      }),
    );
  }),

  // One source by its number: the source, who cites it, its files, and everything else that rests on
  // it (family links, journeys, work, service, names, rival values, ties, records of the enslaved).
  signedIn('GET', '/api/sources/:n', async ({ params, deps }) => {
    if (!/^\d{1,7}$/.test(params.n ?? '')) return error(404, 'not_found', 'That source is not in the record.');
    const snap = await deps.tree.get();
    const n = Number(params.n);
    const source = snap.sourceByN.get(n);
    if (!source) return error(404, 'not_found', 'That source is not in the record.');
    const id = `s${n}`;
    const known = (pid: unknown): pid is string => typeof pid === 'string' && snap.index.pos.has(pid);
    const row = (await deps.db.query<Record<string, unknown>>('SELECT held_by, reference, access, read_as, read_on, repository_id FROM fh.source WHERE id = $1', [id]))[0] ?? {};
    const repository = typeof row.repository_id === 'string' ? ((await deps.db.query<Record<string, unknown>>('SELECT id, name, kind, url FROM fh.repository WHERE id = $1', [row.repository_id]))[0] ?? null) : null;
    const cites = await deps.db.query<Record<string, unknown>>('SELECT person_id, event_id, partnership_id, child_id, parent_id, journey_id, occupation_id FROM fh.citation WHERE source_id = $1 ORDER BY position', [id]);
    // a link that was turned down, or is hidden, is not told here either
    const childIds = cites.map((c) => c.child_id).filter(known);
    const linkRows = childIds.length ? await selectIn<Record<string, unknown>>(deps.db, 'SELECT child_id, parent_id, kind, is_possible FROM fh.parent_link', 'child_id', [...new Set(childIds)], "AND grade <> 'rejected'") : [];
    const links = new Set(linkRows.filter((l) => linkShown(snap.hidden, l)).map((l) => `${String(l.child_id)} ${String(l.parent_id)}`));
    const partnerships = cites.some((c) => c.partnership_id !== null) ? await deps.db.query<Record<string, unknown>>("SELECT id, person_a_id, person_b_id FROM fh.partnership WHERE grade <> 'rejected' AND id IN (SELECT partnership_id FROM fh.citation WHERE source_id = $1)", [id]) : [];
    const occupations = cites.some((c) => c.occupation_id !== null) ? await deps.db.query<Record<string, unknown>>('SELECT id, person_id, title FROM fh.occupation WHERE hidden_at IS NULL AND id IN (SELECT occupation_id FROM fh.citation WHERE source_id = $1)', [id]) : [];
    const service = await deps.db.query<Record<string, unknown>>('SELECT r.id, r.person_id FROM fh.service_record_source x JOIN fh.service_record r ON r.id = x.service_record_id WHERE x.source_id = $1 AND r.hidden_at IS NULL', [id]);
    const cited = snap.citedBy.get(n) ?? [];
    return json(200, {
      source: { ...source, heldBy: row.held_by ?? null, reference: row.reference ?? null, access: row.access ?? null, readAs: row.read_as ?? null, readOn: row.read_on ?? null, repository },
      citedBy: cited.map((p) => ({ id: snap.index.people[p].id, name: snap.index.people[p].name })),
      citedCount: cited.length,
      files: (snap.files.get(n) ?? []).map((f) => ({ id: f.id, role: f.role, page: f.page, name: f.name ?? '', type: f.contentType ?? '', bytes: f.bytes })),
      // what else rests on it: only what is in the record for the reader
      links: cites.filter((c) => known(c.child_id) && known(c.parent_id) && links.has(`${c.child_id} ${c.parent_id}`)).map((c) => ({ childId: c.child_id, parentId: c.parent_id })),
      partnerships: partnerships.filter((p) => known(p.person_a_id) && known(p.person_b_id) && partnershipShown(snap.hidden, p)).map((p) => ({ id: p.id, a: p.person_a_id, b: p.person_b_id })),
      journeys: cites.map((c) => c.journey_id).filter((j): j is string => typeof j === 'string' && snap.journeyById.has(j)),
      occupations: occupations.filter((o) => known(o.person_id)).map((o) => ({ id: o.id, personId: o.person_id, title: o.title })),
      service: service.filter((r) => r.person_id === null || known(r.person_id)).map((r) => ({ id: r.id, personId: r.person_id })),
      ...(await restingOn(deps.db, snap, id)),
    });
  }),

  // A saved copy of one source: the client names the source and the kind, nothing else. The object key
  // comes from the snapshot, the answer is a five-minute presigned link into the archive bucket, and the
  // link fixes the type and disposition so a stored web page downloads instead of rendering.
  signedIn('GET', '/api/sources/:n/copy', async ({ params, req, deps }) => {
    if (!/^\d{1,7}$/.test(params.n ?? '')) return error(404, 'not_found', 'That source is not in the record.');
    const kind = req.query.kind;
    if (!isCopyKind(kind)) return badRequest('kind must be file, text, pdf or wayback.');
    const snap = await deps.tree.get();
    const n = Number(params.n);
    if (!snap.sourceByN.has(n)) return error(404, 'not_found', 'That source is not in the record.');
    const key = copyPath(snap.copies.get(n)?.[kind]);
    if (!key || !deps.archive) return error(404, 'no_copy', 'No saved copy of that kind is kept for this source.');
    const { contentType, disposition } = copyDelivery(key);
    const url = await deps.archive.presign(key, {
      expiresIn: 300,
      signingDate: new Date(deps.now()),
      contentType,
      contentDisposition: disposition,
      cacheControl: 'private, no-store',
    });
    return { status: 302, headers: { location: url, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } };
  }),

  // The files of one source, in page order: scans an admin attached and the saved copies. Names and
  // sizes only; a file is fetched through the route below, never by its storage key.
  signedIn('GET', '/api/sources/:n/files', async ({ params, deps }) => {
    if (!/^\d{1,7}$/.test(params.n ?? '')) return error(404, 'not_found', 'That source is not in the record.');
    const snap = await deps.tree.get();
    const n = Number(params.n);
    if (!snap.sourceByN.has(n)) return error(404, 'not_found', 'That source is not in the record.');
    const files = (snap.files.get(n) ?? []).map((f) => ({ id: f.id, role: f.role, page: f.page, name: f.name ?? '', type: f.contentType ?? '', bytes: f.bytes }));
    return json(200, { source: n, files });
  }),

  // One file of a source, for any signed-in member: a five-minute link that always downloads.
  signedIn('GET', '/api/sources/:n/files/:fileId', async ({ params, deps }) => {
    if (!/^\d{1,7}$/.test(params.n ?? '')) return error(404, 'not_found');
    const snap = await deps.tree.get();
    const file = (snap.files.get(Number(params.n)) ?? []).find((f) => f.id === params.fileId);
    const store = file?.bucket === 'data' ? deps.blobs : deps.archive;
    // as for /copy: the row's key is signed only when it has the shape of a saved copy or an attached scan
    const key = copyPath(file?.key);
    if (!file || !key || !store) return error(404, 'not_found', 'That file is not kept for this source.');
    const { contentType, disposition } = fileDelivery(key, file.name);
    const url = await store.presign(key, { expiresIn: 300, signingDate: new Date(deps.now()), contentType, contentDisposition: disposition, cacheControl: 'private, no-store' });
    return { status: 302, headers: { location: url, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } };
  }),

  signedIn('GET', '/api/media', async ({ req, deps }) => (req.query.part !== undefined ? onePart(req, deps, 'media') : json(200, (await deps.tree.get()).media))),

  // every tag of every picture that says more than "is in it" (a region, the words written there, an order), at once
  signedIn('GET', '/api/media/tags', async ({ req, deps }) =>
    req.query.part !== undefined ? onePart(req, deps, 'tags') : json(200, { tags: Object.fromEntries(markedTags((await deps.tree.get()).tags)) }),
  ),

  // One picture with the people tagged in it (names, years, the region somebody marked) and the
  // tags still waiting for an administrator.
  signedIn('GET', '/api/media/:id', async ({ params, user, deps }) => {
    if (!isMediaId(params.id)) return noSuchPicture();
    const view = await deps.tags.view(user, params.id);
    return view ? json(200, view) : noSuchPicture();
  }),

  // Tag a person in a picture, by selection. It applies at once (200, applied: true), unless a member names somebody who
  // has an account: that waits for them, or an administrator (202, applied: false, with the suggestion's id).
  // `newPerson` instead of `personId`: someone who is not in the tree yet.
  signedIn('POST', '/api/media/:id/tags', ({ req, params, user, deps }) =>
    tagging(async () => {
      if (!isMediaId(params.id)) return noSuchPicture();
      const body = readJsonBody(req);
      return tagAnswer(await withPerson(deps, await deps.tags.change(user, validateTagBody('add', params.id, body.personId, body), { allowDuplicate: body.allowDuplicate === true })));
    }),
  ),

  // "This is someone else": the box of {personId} names another person (or someone new), as one request.
  signedIn('POST', '/api/media/:id/tags/:personId/replace', ({ req, params, user, deps }) =>
    tagging(async () => {
      if (!isMediaId(params.id) || !isId(params.personId)) return noSuchPicture();
      const body = readJsonBody(req);
      return tagAnswer(await withPerson(deps, await deps.tags.change(user, validateReplaceBody(params.id, params.personId, body), { allowDuplicate: body.allowDuplicate === true })));
    }),
  ),

  // Move a tag: another region, other words, another place in the row.
  signedIn('PATCH', '/api/media/:id/tags/:personId', ({ req, params, user, deps }) =>
    tagging(async () => {
      if (!isMediaId(params.id)) return noSuchPicture();
      return tagAnswer(await withPerson(deps, await deps.tags.change(user, validateTagBody('move', params.id, params.personId, readJsonBody(req)))));
    }),
  ),

  // Remove a tag; `?reason=` (plain text, at most 500 characters) is kept with the change.
  signedIn('DELETE', '/api/media/:id/tags/:personId', ({ req, params, user, deps }) =>
    tagging(async () => {
      if (!isMediaId(params.id) || !isId(params.personId)) return noSuchPicture();
      const reason = typeof req.query.reason === 'string' ? req.query.reason.replace(/[<>]/g, '').trim().slice(0, 500) : '';
      return tagAnswer(await withPerson(deps, await deps.tags.change(user, { op: 'remove', mediaId: params.id, personId: params.personId, ...(reason ? { reason } : {}) })));
    }),
  ),

  signedIn('GET', '/api/media/file/:name', async ({ params, deps }) => {
    const name = params.name;
    // Strictly a bare file name, and only one the snapshot actually refers to.
    if (typeof name !== 'string' || !MEDIA_NAME_RE.test(name)) return error(404, 'not_found');
    const snap = await deps.tree.get();
    if (!snap.mediaFiles.has(name)) return error(404, 'not_found');
    // Dating the signature at the start of the hour makes the URL identical for everyone asking
    // within that hour, so browsers can cache the image. It stays valid for two hours from then,
    // which covers a redirect cached for 50 minutes at the very end of the hour.
    const hour = 3600_000;
    const signingDate = new Date(Math.floor(deps.now() / hour) * hour);
    const url = await deps.blobs.presign(`media/${name}`, { expiresIn: 7200, signingDate });
    return { status: 302, headers: { location: url, 'cache-control': 'private, max-age=3000', 'x-content-type-options': 'nosniff' } };
  }),

  // each chapter comes with its cover picture's record, so that the list needs no other picture
  signedIn('GET', '/api/stories', async ({ deps }) => {
    const snap = await deps.tree.get();
    // (one that is not in the record, hidden or removed, is not named either)
    return json(200, snap.storyList.map(({ hero, ...s }) => (hero && snap.mediaById.has(hero) ? { ...s, hero, heroMedia: snap.mediaById.get(hero) } : s)));
  }),

  // one chapter, with `cast`: the people it lists and its text links, as `as` sees them
  signedIn('GET', '/api/stories/:slug', async ({ params, req, user, deps }) => {
    const snap = await recordFor(req, deps);
    const { as, me } = viewOf(req, snap, user);
    const story = isId(params.slug) ? await chapterView(deps, params.slug) : null;
    if (!story) return error(404, 'not_found');
    const cast = firstThatFit(snap, Object.keys(story.refs.people).flatMap((id) => snap.index.pos.get(id) ?? []), me);
    return json(200, { ...story, rev: snap.rev, as, cast });
  }),

  // The site's editor. A save is published at once, and is in the change log.
  signedIn('POST', '/api/stories', ({ req, user, deps }) => answering(() => saveStory(deps, user, readJsonBody(req, MAX_LONG_BODY_BYTES), null))),
  signedIn('PUT', '/api/stories/:slug', ({ req, params, user, deps }) =>
    answering(async () => {
      const current = isId(params.slug) ? await loadChapter(deps.db, params.slug) : null;
      return current ? saveStory(deps, user, readJsonBody(req, MAX_LONG_BODY_BYTES), current) : error(404, 'not_found');
    }),
  ),

  signedIn('GET', '/api/places', async ({ req, deps }) => {
    const q = req.query;
    if (q.scope !== undefined && q.scope !== '' && q.scope !== 'direct' && q.scope !== 'all') return badRequest('scope must be direct or all.');
    const year = (v: string | undefined): number | undefined | null => {
      if (v === undefined || v === '') return undefined;
      return /^\d{1,4}$/.test(v) ? Number(v) : null;
    };
    const from = year(q.from);
    const to = year(q.to);
    if (from === null || to === null) return badRequest('from and to must be years.');
    const snap = await deps.tree.get();
    return json(200, birthplaces(snap.index, { scope: q.scope === 'all' ? 'all' : 'direct', from, to }));
  }),

  // every birth as a nameless event (year, place, guess, direct line), for the Places globe's time slider
  signedIn('GET', '/api/places/births', async ({ deps }) => json(200, birthEvents((await deps.tree.get()).index))),

  // every dated home of everyone, at once: where people were living (not only born), for scrubbing through time
  signedIn('GET', '/api/places/homes', async ({ deps }) => {
    const snap = await deps.tree.get();
    const homes: Record<string, unknown[]> = {};
    for (const [id, list] of snap.homes) homes[id] = list.map((h) => ({ year: h.year, endYear: h.endYear, place: h.place, cc: h.cc ?? '', rg: h.cc ? (h.rg ?? '') : '', lat: h.lat, lon: h.lon, basis: h.basis }));
    return json(200, { homes });
  }),

  // everyone alive, decade by decade, as nameless counts by place: what the globe plays through
  signedIn('GET', '/api/places/alive', async ({ deps }) => json(200, aliveByDecade(await deps.tree.get(), new Date(deps.now()).getUTCFullYear()))),

  // One year: who was alive and where, what was going on there, who was in uniform.
  signedIn('GET', '/api/times', async ({ req, deps }) => {
    const nowYear = new Date(deps.now()).getUTCFullYear();
    if (!/^\d{3,4}$/.test(req.query.year ?? '')) return badRequest('year must be a year, for example 1850.');
    const year = Number(req.query.year);
    if (year < 1000 || year > nowYear) return badRequest(`year must be between 1000 and ${nowYear}.`);
    const snap = await deps.tree.get();
    // journeys: those under way or completed that year, with their ends and stops, to draw as arcs
    return json(200, { ...timesAt(snap, year, nowYear), journeys: journeysIn(snap, year) });
  }),

  // Journeys: travelling from one place to another, with who travelled. Filters: person, kind,
  // yearFrom/yearTo, fromCountry/fromRegion, toCountry/toRegion, ids. With any of ids, family, q, limit, offset,
  // leads, as, first or match, the answer is one page of the list with the travellers on it (core/lookup.ts, `journeyPage`).
  // `match=words`: every word of `q` somewhere in the journey's words or years; `first=`: these people's journeys first;
  // `cast=0`: no `cast` (a picker names nobody).
  signedIn('GET', '/api/journeys', async ({ req, user, deps }) => {
    const q = req.query;
    const f: JourneyFilter = {};
    const year = (v: string | undefined): number | undefined | null => (v === undefined || v === '' ? undefined : /^\d{3,4}$/.test(v) ? Number(v) : null);
    const yearFrom = year(q.yearFrom);
    const yearTo = year(q.yearTo);
    if (yearFrom === null || yearTo === null) return badRequest('yearFrom and yearTo must be years.');
    if (yearFrom !== undefined) f.yearFrom = yearFrom;
    if (yearTo !== undefined) f.yearTo = yearTo;
    for (const k of ['fromCountry', 'fromRegion', 'toCountry', 'toRegion'] as const) {
      const v = filter(q[k]);
      if (v === null) return badRequest('A filter value is not valid.');
      if (v !== undefined) f[k] = v;
    }
    if (q.kind !== undefined && q.kind !== '') {
      if (!(JOURNEY_KINDS as readonly string[]).includes(q.kind)) return badRequest(`kind must be one of ${JOURNEY_KINDS.join(', ')}.`);
      f.kind = q.kind;
    }
    const ids = q.ids === undefined ? null : idList(q.ids, JOURNEYS_MAX_LIMIT);
    if (q.ids !== undefined && !ids?.length) return badRequest(`ids: up to ${JOURNEYS_MAX_LIMIT} journey ids, separated by commas.`);
    const snap = await recordFor(req, deps);
    if (q.person !== undefined && q.person !== '') {
      if (!isId(q.person) || !snap.index.pos.has(q.person)) return noSuchPerson();
      f.person = q.person;
    }
    const journeys = listJourneys(snap, f).filter((j) => !ids || ids.includes(j.id));
    if (!['ids', 'family', 'q', 'limit', 'offset', 'leads', 'as', 'first', 'match', 'cast'].some((k) => q[k] !== undefined)) return json(200, { total: journeys.length, journeys });
    if ((q.q ?? '').length > MAX_QUERY_CHARS) return badRequest('The search text is too long.');
    if (q.match !== undefined && q.match !== 'words') return badRequest('match must be words.');
    const first = q.first === undefined || q.first === '' ? [] : idList(q.first, VISIT_MAX_IDS);
    if (!first) return badRequest(`first: up to ${VISIT_MAX_IDS} ids, separated by commas.`);
    const { as, me } = viewOf(req, snap, user);
    const ask = { family: flag(q.family), leads: flag(q.leads), q: (q.q ?? '').trim(), offset: intParam(q.offset, 0, 0, 999_999_999), limit: intParam(q.limit, JOURNEYS_DEFAULT_LIMIT, 1, JOURNEYS_MAX_LIMIT), ...(q.match ? { words: true } : {}), ...(first.length ? { first } : {}), ...(q.cast === '0' ? { bare: true } : {}) };
    return kept(req, viewTag(snap, `journeys-${shortHash(JSON.stringify([f, ids, ask]))}`, as), () => JSON.stringify({ rev: snap.rev, as, ...journeyPage(snap, journeys, ask, as, me) }));
  }),

  // every dated journey as a nameless arc by decade, for playing through without a request per frame
  signedIn('GET', '/api/journeys/arcs', async ({ deps }) => json(200, journeyArcs(await deps.tree.get()))),

  // One journey: the travellers with names and years, the stops in order, the documents with
  // their files, pictures, places to visit and chapters.
  signedIn('GET', '/api/journeys/:id', async ({ params, deps }) => {
    const detail = isId(params.id) ? journeyDetail(await deps.tree.get(), params.id) : null;
    return detail ? json(200, detail) : error(404, 'not_found', 'That journey is not in the record.');
  }),

  // The wars and the events of the shared timeline as bands for a time axis.
  signedIn('GET', '/api/times/eras', async ({ deps }) => json(200, { eras: eras(await deps.tree.get(), new Date(deps.now()).getUTCFullYear()) })),

  // military service by war, and places to see in person: served as the data build wrote them, joined to
  // the current people (data/service.json, data/visit.json); 404 while a data build predates them
  signedIn('GET', '/api/service', async ({ deps }) => {
    const service = (await deps.tree.get()).service;
    return service ? json(200, service) : error(404, 'not_found', 'The service record has not been published yet.');
  }),

  // With `ids` or `people`, only those places to see (core/lookup.ts, `visitsAsked`): what one story shows. With any of
  // limit, offset, q, rg, person, rel, first, order or graves, one page of them: `order=page` as "Places to visit" lays
  // them out, with its counts (`visitListing`); `graves=<section>`, the burial grounds of one section; else a search.
  signedIn('GET', '/api/visit', async ({ req, user, deps }) => {
    const q = req.query;
    const some = q.ids ?? q.people;
    const named = some === undefined ? null : idList(some, VISIT_MAX_IDS);
    if (some !== undefined && !named?.length) return badRequest(`ids (of places to see) or people: up to ${VISIT_MAX_IDS} ids, separated by commas.`);
    const snap = await recordFor(req, deps);
    if (!snap.visit) return error(404, 'not_found', 'The places to see have not been published yet.');
    if (!named) {
      if (!['limit', 'offset', 'q', 'rg', 'person', 'rel', 'first', 'order', 'graves'].some((k) => q[k] !== undefined)) return json(200, snap.visit);
      return visitPageOf(req, user, snap);
    }
    const { as, me } = viewOf(req, snap, user);
    return kept(req, viewTag(snap, `visit-${shortHash(JSON.stringify([q.ids === undefined, named]))}`, as), () => JSON.stringify({ rev: snap.rev, as, ...visitsAsked(snap, named, q.ids === undefined, me) }));
  }),

  signedIn('GET', '/api/research/scope', async ({ req, deps }) => {
    const id = req.query.personId;
    if (!isId(id)) return noSuchPerson();
    const scope = await deps.research.scope(id);
    return scope ? json(200, scope) : noSuchPerson();
  }),

  signedIn('GET', '/api/research/open', async ({ deps }) => json(200, await deps.research.open())),
];
