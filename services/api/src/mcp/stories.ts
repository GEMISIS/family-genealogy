/**
 * The story tools: read the chapters, pitch an idea for one, send a new one or a new version of one.
 * A story's text is one markdown document (core/story-md.ts): what is read is what is sent back.
 *
 * Every write goes through `deps.suggestions.create`, so a pitch, a draft and an update are all
 * suggestions that wait for an administrator, whoever the caller is; nothing here publishes.
 * Chapters are read from the database (db/story-writer.ts `loadChapters`), the same rows the
 * decision checks a new version against, so the `version` given out is the one it is held to.
 */
import type { StoryDraft } from '../core/blocks';
import { StoryDraftError } from '../core/blocks';
import { STORY_MD_MAX, parseStoryMd, storyDiff, storyMdRefs, storyMdText, validateStoryMd } from '../core/story-md';
import type { Snapshot } from '../core/snapshot';
import type { ListedPitch, Suggestion } from '../core/suggestions';
import { listPitches, storyContext } from '../core/suggestions';
import { draftPictures, readStoryPictures } from '../core/story-pictures';
import { inTime } from '../core/web-files';
import { isId, isPlainObject } from '../core/validate';
import type { Chapter } from '../db/story-writer';
import { loadChapter, loadChapters } from '../db/story-writer';
import { note } from './args';
import { FILES_MS, STORY_PICTURES, fetchFiles, notTooMany, peopleOpen, storyPictures } from './web-files';
import { DRY_RUN, DRY_SAID, SOURCES, refusal, sourcesOf, warnings } from './sources';
import { PEOPLE_IDS, ToolError, object, ref, shorten, siteUrl } from './shared';
import type { ToolContext, ToolDefinition } from './shared';

/** What a story is, in the owner's words: the topic `stories` of `get_help` (help.ts), which the story tools name. */
export const STORY_GUIDE = [
  'What a story is: a good read for its own sake (an event, a journey, a conflict, a mystery, a turning point, or a theme across several people), told start to finish. It does not have to be about one family member or one period. A person\'s life details (born, married, children, died) belong on that person\'s page and are not a story.',
  '1. Pitch an event, not a person. Say it in one sentence with something happening: "The Rowan brothers fought on opposite sides and came home to the same farm." If the sentence is only "the life of Ada Rowan", it belongs on her page.',
  '2. Name what is at stake. Someone must want, risk, lose or discover something: a journey, a quarrel, a disaster, a mystery, a hard choice, or a theme that links several people.',
  '3. Open on the moment: the scene, object or question that makes a reader curious. Never open with a birth date, a parentage or a description of the records.',
  '4. Stay with one story to the end: beginning, turn, outcome. When it is over, stop. Do not go on to the ancestors, the in-laws or the next generation.',
  '5. Leave profile facts on the profile. Cut lists of children, burial places, addresses and causes of death unless the plot needs them. Include only people who do something in the story, and give a kinship label once at most.',
  '6. Use only what the record supports. Never invent dialogue, feelings, motives or weather. Use exact details and short quotations from documents, and add well-known history where it helps the reader.',
  '7. Be honest about doubt, briefly. State an important uncertainty once, in plain words ("The family said he was shot; no report has been found."). Sources go in `[^n]` marks and `sources`, not written out in the prose; evidence grades and research to-do lists do not belong in a story. If the central event is itself doubtful, tell it as a mystery or do not pitch it.',
  '8. Make the search the story only when it has a twist ("A letter proved the Lindens and the Vosses were one family"). A list of which indexes were checked is not a story.',
  '9. End on an outcome or an image: what changed, what was lost, what is still unanswered. Never on a to-do list.',
  '10. Aim for 600 to 1,200 words. Ask before telling a painful story about living people or their close relatives. Name people who were enslaved or harmed as people, not as property or background. Final test: would someone outside the family read it to the end?',
].join('\n');

type Args = Record<string, unknown>;

const PITCHES_MAX = 50;
const EDITS_MAX = 100;
const SAYS_MAX = 300;

/** Said when the family member lets this assistant make changes without review (core/tokens.ts). */
export const PUBLISHED = 'It is on the site already: this family member lets you make changes without review. It is their own change, kept in the change log. Say so, and say what was changed.';
const WAITS = 'Nothing is published by this tool: what you send waits for an administrator, and you say so.';
const UNLESS = ' Only when the family member lets you make changes without review does it apply at once: the answer says which.';
const READ_FIRST = 'Read get_help {"topic": "stories"} once before you write:';

const text = (args: Args, key: string): string | undefined => (args[key] as string | null | undefined)?.trim() || undefined;

const given = (args: Args, keys: readonly string[]): Args => Object.fromEntries(keys.filter((k) => args[k] !== undefined && args[k] !== null && args[k] !== '').map((k) => [k, args[k]]));

const storyUrl = (ctx: ToolContext, slug: string): string => siteUrl(ctx.deps, `s-${slug}`);

/** Said when a story was asked for by an address it had before its title changed. */
const movedNote = (ctx: ToolContext, asked: string, slug: string): void => note(ctx, `"${asked}" is an address this story had before; its slug is now "${slug}".`);

async function send(ctx: ToolContext, body: Record<string, unknown>, more: { pictures?: unknown; dry?: boolean } = {}): Promise<Suggestion> {
  try {
    if (!isPlainObject(body.story)) return await ctx.deps.suggestions.create(ctx.user, body, { via: 'mcp', ...(more.dry ? { dryRun: true } : {}) });
    return await sendStory(ctx, { ...body, sources: sourcesOf(body.sources, 'sources') }, body.story, more.pictures, more.dry === true);
  } catch (e) {
    if (e instanceof StoryDraftError) throw new ToolError(`Refused (invalid_story): ${e.message} Nothing was submitted.`, { code: 'invalid_story', argument: 'markdown' });
    return refusal(e, ctx.deps.now(), 'code' in (e as object) && (e as { code: unknown }).code === 'invalid_story' ? 'markdown' : undefined);
  }
}

/**
 * A story with the new pictures it shows, named by their web address. They come in as those of the site's
 * editor do (core/story-pictures.ts, routes/tree.ts `saveStory`): the story is looked at first, with the
 * pictures standing under the refs it was sent with, and only then are they fetched and stored waiting.
 */
async function sendStory(ctx: ToolContext, body: Record<string, unknown>, story: Record<string, unknown>, sent: unknown, dry: boolean): Promise<Suggestion> {
  const { deps, user } = ctx;
  const { files, list, told } = storyPictures(sent, [story.markdown, story.hero], 'pictures');
  if (!files.length) return deps.suggestions.create(user, body, { via: 'mcp', ...(dry ? { dryRun: true } : {}) });
  notTooMany(files.length);
  const snap = await deps.tree.get();
  for (const p of list) await peopleOpen(ctx, snap, p.people);
  const markdown = String(story.markdown);
  const hero = typeof story.hero === 'string' ? story.hero : undefined;
  const looked = await readStoryPictures({ ...deps, toCome: true }, user, snap, { markdown, hero, pictures: list });
  const asSent = (x: { markdown: string; hero?: unknown }): Record<string, unknown> => ({ ...body, story: { ...story, markdown: x.markdown, ...(x.hero !== undefined ? { hero: x.hero } : {}) } });
  // (looked at by the store itself, which stores nothing yet)
  const seen = await deps.suggestions.create(user, asSent(looked), { via: 'mcp', dryRun: true, pictures: [...looked.ids].map((id) => ({ id })) });
  if (dry) return seen;

  const until = Date.now() + FILES_MS;
  const got = await fetchFiles(ctx, files, until);
  if (got.faults.length) throw new ToolError(`Refused (invalid_file): nothing was submitted. ${got.faults.map((f) => f.message).join(' ')}`, { code: 'invalid_file', argument: 'pictures' });
  try {
    const pictures = await readStoryPictures({ ...deps, images: deps.images && inTime(deps.images, until) }, user, snap, { markdown: told(markdown), ...(hero !== undefined ? { hero: told(hero) } : {}), pictures: list });
    const kept = await pictures.store();
    try {
      return await deps.suggestions.create(user, asSent(kept), { via: 'mcp', pictures: kept.pictures });
    } catch (e) {
      await pictures.drop();
      throw e;
    }
  } finally {
    await deps.uploads.forget(user, got.ids);
  }
}

// ---------------------------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------------------------

function listed(ctx: ToolContext, snap: Snapshot, c: Chapter): Record<string, unknown> {
  const out: Record<string, unknown> = { slug: c.slug, title: c.title };
  for (const k of ['kicker', 'dek', 'branch', 'side'] as const) if (c[k]) out[k] = c[k];
  out.words = storyMdRefs(c.markdown).words;
  out.minutes = snap.storyList.find((s) => s.slug === c.slug)?.minutes ?? 1;
  out.people = c.people?.length ?? 0;
  out.origin = c.origin;
  if (c.editedOnSite) out.editedOnSite = true;
  out.version = c.version;
  out.url = storyUrl(ctx, c.slug);
  return out;
}

/** What the document refers to, resolved: names, captions and source titles. */
function resolved(ctx: ToolContext, snap: Snapshot, c: Chapter): Record<string, unknown> {
  const refs = storyMdRefs(c.markdown);
  const out: Record<string, unknown> = {};
  const some = (key: string, list: unknown[]) => {
    if (list.length) out[key] = list;
  };
  const listedPeople = c.people ?? [];
  some('people', listedPeople.map((id) => ref(ctx, snap, id)));
  some('mentioned', refs.people.filter((id) => !listedPeople.includes(id)).map((id) => ref(ctx, snap, id)));
  const captions = new Map(parseStoryMd(c.markdown).flatMap((b) => (b.picture ? [[b.picture.id, storyMdText(b.picture.caption)] as const] : [])));
  some('pictures', refs.media.map((id) => ({ id, caption: captions.get(id) || snap.mediaById.get(id)?.caption || '' })));
  some('places', refs.visits.map((id) => {
    const v = snap.visitById.get(id);
    return v ? { id, title: v.title, where: [v.institution, v.town, v.region, v.country].filter(Boolean).join(', ') } : { id };
  }));
  some('journeys', refs.journeys.map((id) => {
    const j = snap.journeyById.get(id);
    return j ? { id, title: j.title, url: siteUrl(ctx.deps, `journey-${id}`) } : { id };
  }));
  const general = (c.generalSources ?? []).filter((n) => snap.sourceByN.has(n) && !refs.sources.includes(n));
  some('sources', [...refs.sources, ...general].flatMap((n) => {
    const s = snap.sourceByN.get(n);
    return s ? [{ n, cite: `[^${n}]`, title: s.title, ...(s.url ? { url: s.url } : {}), ...(s.says ? { says: shorten(s.says, SAYS_MAX) } : {}), cited: refs.cited[n] ?? 0 }] : [];
  }));
  some('generalSources', general);
  return out;
}

export const getStory: ToolDefinition = {
  name: 'get_story',
  title: 'Read a story',
  readOnly: true,
  description:
    'The stories of the family history (also called chapters). Without `slug`: the list. With `slug`: the story as `markdown` with its `version`, both of which update_story needs, and what its marks point at: people, pictures, places, journeys and `sources` (`cite` is the mark to write). ' +
    'Stories are the family\'s own narrative; for the evidence behind a statement, open the person with get_person or the numbers with search_sources.',
  inputSchema: object({ slug: { type: 'string', description: 'From the list.', maxLength: 80 } }),
  async run(args, ctx) {
    const snap = await ctx.deps.tree.get();
    let slug = text(args, 'slug');
    if (!slug) return { stories: (await loadChapters(ctx.deps.db)).map((c) => listed(ctx, snap, c)) };
    // a title sent for the slug
    if (!snap.storyBySlug.has(slug)) {
      const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      const found = snap.storyList.filter((s) => fold(s.title) === fold(slug as string) || fold(s.slug) === fold(slug as string));
      if (found.length === 1) {
        note(ctx, `Read "slug": "${slug.slice(0, 60)}" as the id "${found[0]!.slug}".`);
        slug = found[0]!.slug;
      }
    }
    const c = isId(slug) ? await loadChapter(ctx.deps.db, slug) : null;
    if (!c) throw new ToolError('No story with that slug. Call get_story without arguments to list the stories.');
    if (c.slug !== slug) movedNote(ctx, slug, c.slug);
    const out: Record<string, unknown> = listed(ctx, snap, c);
    delete out.people;
    if (c.hero) out.hero = c.hero;
    out.markdown = c.markdown;
    Object.assign(out, resolved(ctx, snap, c));
    try {
      validateStoryMd(c.markdown, storyContext(snap));
    } catch (e) {
      if (!(e instanceof StoryDraftError)) throw e;
      out.problem = `An update of this story is refused until this is fixed in it: ${e.message}`;
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// pitches
// ---------------------------------------------------------------------------------------------

function pitchView(ctx: ToolContext, snap: Snapshot, p: ListedPitch): Record<string, unknown> {
  const out: Record<string, unknown> = { id: p.id, pitch: p.pitch, why: p.why, people: p.people.map((id) => ref(ctx, snap, id)), state: p.state, pitchedBy: p.mine ? 'you (this family member)' : p.by, pitched: p.created };
  if (p.opening) out.opening = p.opening;
  if (p.drawsOn) out.draws_on = p.drawsOn;
  if (p.relatedStory) out.related_story = p.relatedStory;
  if (p.note) out.note = p.note;
  if (p.writtenAs) out.story = { slug: p.writtenAs, url: storyUrl(ctx, p.writtenAs) };
  return out;
}

export const listStoryPitches: ToolDefinition = {
  name: 'list_story_pitches',
  title: 'Story ideas',
  readOnly: true,
  description:
    'Ideas for stories and where each stands: `yours` (what this family member has pitched, with its `state`), and `unwritten`, every accepted idea that nobody has written yet: pick one up and send the story with propose_story, giving its `id` as `pitchId`.',
  inputSchema: object({}),
  async run(_args, ctx) {
    const snap = await ctx.deps.tree.get();
    const all = await listPitches(ctx.deps.db, ctx.user.sub);
    const yours = all.filter((p) => p.mine);
    const unwritten = all.filter((p) => p.state === 'accepted');
    return {
      yours: yours.slice(0, PITCHES_MAX).map((p) => pitchView(ctx, snap, p)),
      unwritten: unwritten.slice(0, PITCHES_MAX).map((p) => pitchView(ctx, snap, p)),
      truncated: yours.length > PITCHES_MAX || unwritten.length > PITCHES_MAX,
    };
  },
};

export const pitchStory: ToolDefinition = {
  name: 'pitch_story',
  title: 'Pitch a story',
  readOnly: false,
  sourced: { by: 'none', why: 'An idea for a story: nothing of it joins the record.' },
  once: true,
  description:
    'Send an idea for a story, not a draft. Read get_help {"topic": "stories"} once before your first: what makes a story. Pitch an event with something at stake, not a person: life summaries ("the life of …") are declined. No source is needed. Look in get_story and list_story_pitches first, so an idea is not sent twice. ' + WAITS + ' A yes only marks the idea as wanted.',
  help: 'stories',
  inputSchema: object(
    {
      pitch: { type: 'string', minLength: 20, maxLength: 300, description: 'The story in one sentence with something happening.' },
      why: { type: 'string', minLength: 20, maxLength: 1500, description: 'What is at stake, and why it is a good read.' },
      people: PEOPLE_IDS(30, 'Ids of who is in it.'),
      draws_on: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 200 }, description: 'Records, journeys or source numbers it would use, a line each.' },
      opening: { type: 'string', maxLength: 600, description: 'How it would open: the moment, object or question.' },
      related_story: { type: 'string', maxLength: 60, description: 'Slug of a story it would grow out of.' },
    },
    ['pitch', 'why'],
  ),
  async run(args, ctx) {
    const made = await send(ctx, { kind: 'story-pitch', pitch: { pitch: args.pitch, why: args.why, people: args.people, drawsOn: args.draws_on, opening: args.opening, relatedStory: args.related_story } });
    return {
      id: made.id,
      status: made.status,
      kind: made.kind,
      message: 'The idea is saved. An administrator of the site will say yes or no; nothing has been published. The family member can follow it with list_story_pitches or under "My suggestions" on the site.',
    };
  },
};

// ---------------------------------------------------------------------------------------------
// drafts
// ---------------------------------------------------------------------------------------------

const MARKED_BY = 'Its mark in the text: `[^ref]`.';

const STORY_PROPERTIES = {
  title: { type: 'string', minLength: 3, maxLength: 160, description: 'Title.' },
  kicker: { type: 'string', maxLength: 80, description: 'A short line above the title.' },
  dek: { type: 'string', maxLength: 300, description: 'One sentence under the title.' },
  hero: { type: 'string', maxLength: 80, description: 'Picture at the head: its id, or `upload:<ref>`.' },
  people: PEOPLE_IDS(60, 'Ids of who it is about, most important first.'),
  pictures: STORY_PICTURES('the story'),
};
export const STORY_TOOLS_HELP = [
  'pitch_story sends an idea and list_story_pitches shows ideas waiting to be written; propose_story sends a new story and update_story a new version of one. The site\'s stories (also called chapters) are pieces to read, apart from the profiles and the life story on a person\'s page.',
  'A pitch has its `state`: "waiting" for an administrator, "accepted", "declined" with the note, "withdrawn", or "written". No link or citation is needed for one.',
  'A draft or a new version waits for an administrator, who publishes it or declines it, whoever you are (once published, it can be edited on the site). The one exception: a family member who lets this assistant make changes without review; then it applies at once as their own change, and the answer says so.',
  'propose_story needs `title`, `markdown`, `summary` (one sentence: what happens in the story) and `sources`. `details` are notes for the administrator: what is well sourced, what is family story, what you are unsure of. `side` is "p", the father\'s side, or "m", the mother\'s side, of the children at the root of the tree. `slug` is made from the title when left out; one that is taken is refused.',
  'Sources are required: `sources` lists what the story rests on, and a mark after each sentence that states a fact says which (`[^ref]`, or `[^12]` for source 12 of the record). A text without any mark is refused, and passages without one are named in `warnings`. Say who wrote every quote.',
  'Person ids, picture ids, place-to-visit ids, journey ids and source numbers must exist in the record (search_people, get_person, search_sources, list_places_to_see, list_journeys). Places are towns or villages, never street addresses. For living people and children write only what the family has supplied or what is published.',
  '',
  'update_story. First read it: get_story {"slug": …}. Send its `slug`, its `version` (refused with changed_since when the story has changed meanwhile: read it again), a `summary` of what you changed and why, and either `markdown` (the whole new document) or `edits`: [{"old_text": …, "new_text": …}], applied in order, each `old_text` occurring exactly once in the text as it then stands (an empty `new_text` takes it out).',
  '`title`, `kicker`, `dek`, `hero` and `people` may be given too; what is left out or empty stays as it is. A story\'s slug is made from its title: once a new title is approved the story has a new slug, and the old one still finds it.',
  'Its `sources` may be left out only when you add no paragraph, list, quote or opening line, every one of those you change was marked `[^n]` and keeps all its marks, and every quote you change keeps its `> —` line. Headings, pictures, cards and the title need none. Otherwise send what the new text rests on and mark it there: `[^ref]`, or `[^n]` for one the record has. An addition without any mark is refused. `sources` alone adds sources to the story as a whole.',
  'A new version should move the story towards the guide: one event told to its end, with profile facts, evidence grades and research to-do lists taken out.',
  'Example: propose_story {"title":"The mill","markdown":"They sold the mill in the week of the flood.[^mill-deed]","summary":"The flood takes the mill, and they sell what is left.","sources":[{"ref":"mill-deed","title":"Deed of the mill","citation":"Tarrow County, deed book 4, page 12","says":"Tom Rowan sells the mill in 1871","read":"image"}],"dry_run":true}',
].join('\n');

const newPictures = (made: Suggestion): Record<string, unknown> => {
  const n = draftPictures(made.proposed).length;
  return n ? { newPictures: n } : {};
};

export const proposeStory: ToolDefinition = {
  name: 'propose_story',
  title: 'Propose a story',
  readOnly: false,
  sourced: { by: 'text' },
  once: true,
  description:
    `Send the full draft of a NEW story, as one markdown document. ${READ_FIRST} the family's guide to what a story is, the format, the source marks, new pictures. ` +
    'It tells one event to its end; a life summary belongs on the person\'s page. A mark after each sentence that states a fact says which source it rests on (`[^ref]` for one of `sources`, `[^12]` for source 12 of the record): a text without any is refused. ' +
    `${WAITS}${UNLESS} To change a story use update_story.`,
  help: 'stories',
  inputSchema: object(
    {
      ...STORY_PROPERTIES,
      markdown: { type: 'string', minLength: 1, maxLength: STORY_MD_MAX, description: 'The text.' },
      slug: { type: 'string', maxLength: 60, description: 'Its address; made from the title when left out.' },
      branch: { type: 'string', maxLength: 80, description: 'A branch id (list_branches).' },
      side: { type: 'string', enum: ['p', 'm'], description: 'Father\'s or mother\'s side of the children at the root of the tree.' },
      summary: { type: 'string', minLength: 3, maxLength: 300, description: 'One sentence: what happens in the story.' },
      details: { type: 'string', maxLength: 10000, description: 'For the administrator: what you are unsure of.' },
      sources: SOURCES('The evidence.', { ref: MARKED_BY }),
      dry_run: DRY_RUN,
      pitchId: { type: 'string', maxLength: 80, description: 'The pitch it writes (list_story_pitches).' },
    },
    ['title', 'markdown', 'summary', 'sources'],
  ),
  async run(args, ctx) {
    const slug = text(args, 'slug');
    const taken = slug && isId(slug) ? await loadChapter(ctx.deps.db, slug) : null;
    if (taken) throw new ToolError(`A story with the slug "${taken.slug}" exists${taken.slug === slug ? '' : `, and "${slug}" is an address it had before`}. To change it, read it with get_story {"slug": "${taken.slug}"} and use update_story. Nothing was submitted.`);
    const story = { title: args.title, markdown: args.markdown ?? '', ...given(args, ['slug', 'kicker', 'dek', 'branch', 'side', 'hero', 'people']) };
    const pitchId = text(args, 'pitchId');
    const made = await send(ctx, { kind: 'story', summary: args.summary, details: args.details ?? '', sources: args.sources, story, newStory: true, ...(pitchId ? { pitchId } : {}) }, { pictures: args.pictures, dry: args.dry_run === true });
    const draft = made.proposed?.story as StoryDraft;
    if (args.dry_run === true) return { dryRun: true, words: storyMdRefs(draft.markdown).words, outcome: ctx.user.assistantChanges ? 'applied at once' : 'waits for an administrator', ...warnings(made.warnings), message: DRY_SAID };
    return {
      id: made.id,
      status: made.status,
      kind: made.kind,
      words: storyMdRefs(draft.markdown).words,
      replaces: null,
      ...newPictures(made),
      ...(pitchId ? { pitchId } : {}),
      ...warnings(made.warnings),
      message: made.status === 'approved' ? PUBLISHED : 'The draft is saved and is waiting for review. Nothing has been published: an administrator of the site must read it and publish it first. The family member can follow it under "My suggestions" on the site.',
    };
  },
};

/** The text with each `old_text` replaced in turn; each must stand exactly once in the text as it is by then. */
function edited(markdown: string, edits: unknown): string {
  if (!Array.isArray(edits) || !edits.length) throw new ToolError(`"edits" is a list of 1 to ${EDITS_MAX} replacements. Nothing was submitted.`);
  return edits.reduce((out: string, raw: unknown, i: number) => {
    const bad = (why: string): never => {
      throw new ToolError(`edits[${i}]: ${why} Nothing was submitted.`);
    };
    if (!isPlainObject(raw) || typeof raw.old_text !== 'string' || !raw.old_text || typeof raw.new_text !== 'string' || Object.keys(raw).length !== 2) return bad('each edit is {"old_text": "…", "new_text": "…"}, and old_text is not empty.');
    const old = raw.old_text.replace(/\r\n?/g, '\n');
    let times = 0;
    for (let at = out.indexOf(old); at >= 0 && times < 20; at = out.indexOf(old, at + 1)) times++;
    if (!times) return bad('old_text does not occur in the story as it stands (after the edits before it). Copy it exactly from get_story.');
    if (times > 1) return bad(`old_text occurs ${times < 20 ? times : 'very many'} times in the story. Include more of the text around it, so that it occurs once.`);
    const at = out.indexOf(old);
    return out.slice(0, at) + raw.new_text + out.slice(at + old.length);
  }, markdown);
}

export const updateStory: ToolDefinition = {
  name: 'update_story',
  title: 'Propose a new version of a story',
  readOnly: false,
  sourced: { by: 'text' },
  once: true,
  description:
    `Send a new version of a story. ${READ_FIRST} the guide, the format, when new sources are needed. First get_story {"slug": …}: send its \`version\` back (refused with changed_since when the story has changed meanwhile) with either \`markdown\`, the whole new text, or \`edits\`, each \`old_text\` occurring exactly once. What is left out stays as it is. ` +
    `What you add needs a source and its mark (\`[^ref]\`, \`[^n]\`). ${WAITS} The story stays as it is until then.${UNLESS}`,
  help: 'stories',
  inputSchema: object(
    {
      slug: { type: 'string', maxLength: 60, description: 'The story to change.' },
      version: { type: 'string', maxLength: 40, description: 'As get_story gave it.' },
      summary: { type: 'string', minLength: 3, maxLength: 300, description: 'What you changed and why.' },
      markdown: { type: 'string', minLength: 1, maxLength: STORY_MD_MAX, description: 'The whole new text, or `edits`.' },
      edits: {
        type: 'array',
        minItems: 1,
        maxItems: EDITS_MAX,
        items: { type: 'object', properties: { old_text: { type: 'string', maxLength: STORY_MD_MAX }, new_text: { type: 'string', maxLength: STORY_MD_MAX } }, required: ['old_text', 'new_text'], additionalProperties: false },
        description: 'Replacements, in order; or `markdown`.',
      },
      ...STORY_PROPERTIES,
      details: { type: 'string', maxLength: 10000, description: 'For the administrator.' },
      sources: SOURCES('What the additions rest on.', { ref: MARKED_BY }),
      dry_run: DRY_RUN,
    },
    ['slug', 'version', 'summary'],
  ),
  async run(args, ctx) {
    const slug = text(args, 'slug');
    const current = slug && isId(slug) ? await loadChapter(ctx.deps.db, slug) : null;
    if (!current) throw new ToolError('There is no story with that slug. get_story without arguments lists them; a new story is sent with propose_story. Nothing was submitted.');
    if (slug && current.slug !== slug) movedNote(ctx, slug, current.slug);
    if (text(args, 'version') !== current.version) {
      throw new ToolError(`Refused (changed_since): that is not the story's current version. Read it again with get_story {"slug": "${current.slug}"}, make the change to what it says now and send its new \`version\`. Nothing was submitted.`);
    }
    const has = (k: string) => args[k] !== undefined && args[k] !== null;
    if (has('markdown') && has('edits')) throw new ToolError('Send `markdown` or `edits`, not both. Nothing was submitted.');
    const fields = given(args, ['title', 'kicker', 'dek', 'hero', 'people']);
    if (!has('markdown') && !has('edits') && !has('sources') && !Object.keys(fields).length) throw new ToolError('Say what changes: `markdown`, `edits`, `sources`, or a new title, kicker, dek, hero or people. Nothing was submitted.');
    const markdown = has('markdown') ? args.markdown : has('edits') ? edited(current.markdown, args.edits) : current.markdown;
    const story = { title: current.title, ...fields, slug: current.slug, markdown };
    const made = await send(ctx, { kind: 'story', summary: args.summary, details: args.details ?? '', sources: args.sources, story, base: current.version }, { pictures: args.pictures, dry: args.dry_run === true });
    const draft = made.proposed?.story as StoryDraft;
    const diff = storyDiff(current, { ...current, ...draft });
    const count = (op: string) => diff.blocks.filter((b) => b.op === op).length;
    if (args.dry_run === true) return { dryRun: true, replaces: current.slug, changes: { added: count('added'), removed: count('removed'), changed: count('changed'), fields: diff.fields.map((f) => f.name) }, outcome: ctx.user.assistantChanges ? 'applied at once' : 'waits for an administrator', ...warnings(made.warnings), message: DRY_SAID };
    return {
      id: made.id,
      status: made.status,
      kind: made.kind,
      replaces: current.slug,
      url: storyUrl(ctx, current.slug),
      words: diff.words,
      ...newPictures(made),
      changes: { added: count('added'), removed: count('removed'), changed: count('changed'), fields: diff.fields.map((f) => f.name) },
      ...warnings(made.warnings),
      message: made.status === 'approved' ? PUBLISHED : 'The new version is saved and is waiting for review. The story on the site has not changed: an administrator must approve the new version first. The family member can follow it under "My suggestions" on the site.',
    };
  },
};
