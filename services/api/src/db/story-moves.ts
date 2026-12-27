/**
 * A story's address (`/stories/<slug>`) is made from its title and follows it; every earlier address
 * keeps working.
 *
 * `fh.story.slug` is the address and the key at once, so a story that moves is written under its new
 * slug with everything that hangs off it, and its old row stays as a marker: hidden, emptied of its
 * text, `moved_to` naming the address the story has now. Each move points every marker of the story at
 * the new address, so a former address is always one step from the current one. A marker keeps the
 * address from ever going to another story; the story itself may come back to it, and then the marker
 * is gone (so there are no loops).
 *
 * Two things move a story: a title changed on the site (`followTitle`, inside the transaction that
 * publishes the text), and a chapter file that says where it used to be (`placeStories`, before the
 * import looks at the chapters). Whoever holds a slug asks `currentStorySlug`.
 */
import { slugOf } from '../core/blocks';
import type { Story } from '../core/types';
import { isPlainObject } from '../core/validate';
import { hashOf } from './records';
import type { Actor } from './sync';
import { Plan } from './sync';
import type { Db, Queryable, Row } from './types';

/** `fh.story.hidden_by` of a chapter the import took off the site, and of a former address the import left behind. */
export const RETIRED_BY = 'import';

/** The address a story has now, given any address it has or had; null when no story has or had it. (A story taken off the site still has its own.) */
export async function currentStorySlug(q: Queryable, slug: string): Promise<string | null> {
  const seen = new Set<string>();
  for (let at = slug; !seen.has(at); ) {
    seen.add(at);
    const row = (await q.query<{ moved_to: string | null }>('SELECT moved_to FROM fh.story WHERE slug = $1', [at]))[0];
    if (!row) return null;
    if (row.moved_to === null) return at;
    at = row.moved_to;
  }
  return null;
}

export interface StoryMove {
  /** Where the story is now, and its title there. */
  slug: string;
  title: string;
  /** Its title when it left this address. */
  was: string;
}

/** Every former address, with where its story is now. */
export async function storyMoves(q: Queryable): Promise<Map<string, StoryMove>> {
  const rows = await q.query<{ former: string; was: string; slug: string; title: string }>('SELECT f.slug AS former, f.title AS was, s.slug, s.title FROM fh.story f JOIN fh.story s ON s.slug = f.moved_to WHERE f.moved_to IS NOT NULL');
  return new Map(rows.map((r) => [r.former, { slug: r.slug, title: r.title, was: r.was }]));
}

/**
 * Suggestions as they read today: a draft for a story that has moved since is one for the story where it
 * is now, and so are the stories a pitch names. A draft always carries a title; one that is still the
 * title the story had at the address it names was not the writer's change, so it does not take the story's
 * new title back. The rows themselves are left as they were sent.
 */
export async function followStoryMoves<T extends { kind?: unknown; status?: unknown; proposed?: unknown }>(q: Queryable, rows: T[]): Promise<T[]> {
  if (!rows.some((r) => r.kind === 'story' || r.kind === 'story-pitch')) return rows;
  const moves = await storyMoves(q);
  if (!moves.size) return rows;
  return rows.map((r) => {
    const p = r.proposed;
    if (!isPlainObject(p)) return r;
    if (r.kind === 'story' && isPlainObject(p.story)) {
      // (a new story that waits names an address it would like, not a story)
      const to = p.newStory === true && r.status !== 'approved' ? undefined : moves.get(String(p.story.slug));
      if (!to) return r;
      const title = r.status !== 'approved' && p.story.title === to.was ? to.title : p.story.title;
      return { ...r, proposed: { ...p, story: { ...p.story, slug: to.slug, title } } };
    }
    if (r.kind === 'story-pitch' && isPlainObject(p.pitch)) {
      const pitch: Record<string, unknown> = { ...p.pitch };
      for (const k of ['writtenAs', 'relatedStory']) if (typeof pitch[k] === 'string') pitch[k] = moves.get(pitch[k])?.slug ?? pitch[k];
      return { ...r, proposed: { ...p, pitch } };
    }
    return r;
  });
}

/** An address nobody else has: the wanted one, or `-2`, `-3`, … when a story has it or had it (hidden ones too). `own`: the story it is for, whose own addresses, former ones included, are free to it. */
export async function freeSlug(q: Queryable, wanted: string, own?: string): Promise<string> {
  const stem = wanted.slice(0, 56);
  const rows = await q.query<{ slug: string; moved_to: string | null }>('SELECT slug, moved_to FROM fh.story WHERE slug = $1 OR slug LIKE $2', [wanted, `${stem}-%`]);
  const taken = new Set(rows.filter((r) => own === undefined || (r.slug !== own && r.moved_to !== own)).map((r) => r.slug));
  let slug = wanted;
  for (let n = 2; taken.has(slug); n++) slug = `${stem}-${n}`;
  return slug;
}

export interface MoveOptions {
  at: string;
  /** An account id, or `RETIRED_BY`: whether it was the site or the research that moved it decides who may move it again. */
  by: string;
}

/** Leaves `from` as a marker for `to`, and points at `to` whatever pointed at `from`. */
async function mark(q: Queryable, from: string, to: string, { at, by }: MoveOptions): Promise<void> {
  await q.execute('UPDATE fh.story SET moved_to = $2, hidden_at = $3, hidden_by = $4, body = NULL, body_md = NULL, body_md_research = NULL, general_sources = NULL, import_hash = NULL, updated_at = $3, updated_by = $4 WHERE slug = $1', [from, to, at, by]);
  await q.execute('UPDATE fh.story SET moved_to = $2 WHERE moved_to = $1', [from, to]);
}

const logMove = (plan: Plan, from: string, to: string, suggestionId: string | null = null): void => plan.log({ table: 'story', rowId: to, action: 'move', before: { slug: from }, after: { slug: to }, suggestionId });

/**
 * Moves a story to an address that is free, or was its own. Written at once, inside the caller's
 * transaction, so that what is planned after it finds the story at its new address; the entry for the
 * change log goes into `plan`.
 */
export async function moveStory(q: Queryable, plan: Plan, from: string, to: string, opts: MoveOptions & { suggestionId?: string | null }): Promise<void> {
  const row = (await q.query<Row>('SELECT * FROM fh.story WHERE slug = $1 AND moved_to IS NULL', [from]))[0];
  const there = (await q.query<{ moved_to: string | null }>('SELECT moved_to FROM fh.story WHERE slug = $1', [to]))[0];
  if (!row || from === to || (there && there.moved_to !== from)) throw new Error('A story can only be moved to an address no other story has or had.');
  if (there) await q.execute('DELETE FROM fh.story WHERE slug = $1', [to]);
  // every column the row has, whichever migration brought it
  const columns = Object.keys(row).filter((c) => c !== 'slug').join(', ');
  await q.execute(`INSERT INTO fh.story (slug, ${columns}) SELECT $2::text, ${columns} FROM fh.story WHERE slug = $1`, [from, to]);
  for (const table of ['fh.story_person', 'fh.story_place', 'fh.story_journey']) await q.execute(`UPDATE ${table} SET story_slug = $2 WHERE story_slug = $1`, [from, to]);
  await mark(q, from, to, opts);
  logMove(plan, from, to, opts.suggestionId);
}

/**
 * Where a story's new text goes, given the address it was sent for and its title: the address it has
 * now, or, when the title is another than the story has, the one made from the new title, with the story
 * moved there. An address no story has or had is a new story's, and is given back as it is.
 */
export async function followTitle(q: Queryable, plan: Plan, slug: string, title: string, opts: MoveOptions & { suggestionId?: string | null }): Promise<string> {
  const from = await currentStorySlug(q, slug);
  if (from === null) return slug;
  const had = (await q.query<{ title: string }>('SELECT title FROM fh.story WHERE slug = $1', [from]))[0]?.title;
  // a title that is not two letters or digits long makes no address (core/story-md.ts): the story stays where it is
  const wanted = title === had ? '' : slugOf(title);
  const to = wanted.length > 1 ? await freeSlug(q, wanted, from) : from;
  if (to !== from) await moveStory(q, plan, from, to, opts);
  return to;
}

// ---------------------------------------------------------------------------------------------
// the import
// ---------------------------------------------------------------------------------------------

/** What the import knows of a stored story before it looks at its text. */
export interface StoryState extends Row {
  slug: string;
  import_hash: string | null;
  contributed_by: string | null;
  site_edited_at: unknown;
  hidden_at: unknown;
  hidden_by: string | null;
  moved_to: string | null;
}

export const editedOnSite = (r: StoryState): boolean => r.contributed_by !== null || r.site_edited_at != null;

/** The addresses a chapter file says the chapter had (`"was": ["old-mill"]`). */
export const formerSlugs = (s: Story): string[] => (Array.isArray(s.was) ? [...new Set(s.was.filter((w): w is string => typeof w === 'string' && w !== '' && w !== s.slug))] : []);

/** The hash of a chapter as the workspace has it, under `slug`. The format is part of it, so a change to the conversion re-imports every chapter; where it used to be is not. */
const chapterHash = ({ was: _was, ...s }: Story, slug = s.slug): string => hashOf({ format: 2, s: { ...s, slug } });

export interface PlacedStories {
  /** The workspace's chapters, each under the address it has on the site. */
  stories: Story[];
  /** By that address: the hash of the chapter as the workspace has it. */
  hashes: Map<string, string>;
  /** The chapters of which nothing changed but the address. */
  onlyMoved: Set<string>;
  /** Every stored story, as it is after the moves. */
  rows: Map<string, StoryState>;
  /** How many were moved. */
  moved: number;
  /** A dry run only, which moves nothing: the address a story to be moved is still stored under. */
  stored(slug: string): string;
}

/**
 * Finds the stored story of each chapter of a workspace, and moves those whose file has another `slug`
 * now. A chapter is the story at its own address, else (when that is a former address) the story that
 * left it, else the story at an address its `was` names. It is moved to the file's `slug`, unless its
 * address was changed on the site: that one stands, unless `was` names it. What the file calls the chapter,
 * and every address in `was`, leads to the story from then on.
 *
 * Runs before the rest of the import is worked out, a transaction for each chapter that moves: what
 * follows then finds every story, with its links, where it belongs. Running it again moves nothing.
 */
export async function placeStories(db: Db, given: readonly Story[], opts: { nowMs: number; actor: Actor; dryRun: boolean; skipped: string[] }): Promise<PlacedStories> {
  const { skipped } = opts;
  const rows = new Map((await db.query<StoryState>('SELECT slug, import_hash, contributed_by, site_edited_at, hidden_at, hidden_by, moved_to FROM fh.story')).map((r) => [r.slug, r]));
  const out: PlacedStories = { stories: [], hashes: new Map(), onlyMoved: new Set(), rows, moved: 0, stored: (slug) => storedAt.get(slug) ?? slug };
  const storedAt = new Map<string, string>();
  const by: MoveOptions = { at: new Date(opts.nowMs).toISOString(), by: RETIRED_BY };
  const current = (slug: string): string => rows.get(slug)?.moved_to ?? slug;
  const movedOnSite = (slug: string): boolean => [...rows.values()].some((r) => r.moved_to === slug && r.hidden_by !== RETIRED_BY);
  const run = async (write: (q: Queryable, plan: Plan) => Promise<void>): Promise<void> => {
    if (opts.dryRun) return;
    await db.tx(async (q) => {
      const plan = new Plan();
      await write(q, plan);
      await plan.applyIn(q, { actor: opts.actor, nowMs: opts.nowMs });
    });
  };
  /** The same in memory. */
  const marked = (from: string, to: string): void => {
    for (const r of rows.values()) if (r.moved_to === from) r.moved_to = to;
    rows.set(from, { slug: from, import_hash: null, contributed_by: null, site_edited_at: null, hidden_at: by.at, hidden_by: RETIRED_BY, moved_to: to });
  };

  const own = new Set(given.map((s) => s.slug));
  const claimed = new Set([...own].filter((slug) => rows.get(slug)?.moved_to === null));
  for (const s of given) {
    const was = formerSlugs(s).filter((w) => {
      if (own.has(w)) skipped.push(`chapter ${s.slug}: "was" names ${w}, which is the address of another chapter; left out`);
      return !own.has(w);
    });
    let at = s.slug;
    if (!claimed.has(s.slug)) {
      // the story that left this address, or else the research's story at one the file names
      const from = rows.has(s.slug) ? [current(s.slug)] : was.filter((w) => rows.has(w)).map(current).filter((x) => rows.get(x)?.import_hash != null);
      const found = from.find((x) => rows.has(x) && !claimed.has(x));
      if (found === undefined && rows.has(s.slug)) {
        skipped.push(`chapter ${s.slug}: this is a former address of the chapter now at ${current(s.slug)}, so another chapter cannot have it; left out`);
        continue;
      }
      if (found !== undefined && (was.includes(found) || !movedOnSite(found))) {
        await run((q, plan) => moveStory(q, plan, found, s.slug, by));
        rows.set(s.slug, { ...(rows.get(found) as StoryState), slug: s.slug });
        marked(found, s.slug);
        if (opts.dryRun) storedAt.set(s.slug, found);
        out.moved++;
      } else if (found !== undefined) {
        skipped.push(`chapter ${s.slug}: its address was changed on the site and stays ${found}`);
        at = found;
      }
      claimed.add(at);
    }

    // every other address of the chapter leads to it
    for (const w of at === s.slug ? was : [s.slug, ...was]) {
      const row = rows.get(w);
      if (w === at || row?.moved_to === at) continue;
      if (row && (row.moved_to !== null || row.import_hash === null || editedOnSite(row))) {
        skipped.push(`chapter ${s.slug}: "was" names ${w}, which ${row.moved_to !== null ? `leads to ${row.moved_to}` : 'has a story of its own that was written or changed on the site'}; left as it is`);
        continue;
      }
      await run(async (q, plan) => {
        if (row) {
          // two chapters of the research are one now: what the site tied to the old one is tied to the other
          await q.execute('UPDATE fh.story_journey SET story_slug = $2 WHERE story_slug = $1 AND journey_id NOT IN (SELECT journey_id FROM fh.story_journey WHERE story_slug = $2)', [w, at]);
          for (const table of ['fh.story_person', 'fh.story_place', 'fh.story_journey']) await q.execute(`DELETE FROM ${table} WHERE story_slug = $1`, [w]);
        } else await q.execute('INSERT INTO fh.story (slug, title) VALUES ($1, $2)', [w, s.title ?? s.slug]);
        await mark(q, w, at, by);
        logMove(plan, w, at);
      });
      marked(w, at);
    }

    const have = rows.get(at)?.import_hash;
    if (have != null && formerSlugs(s).some((w) => have === chapterHash(s, w))) out.onlyMoved.add(at);
    out.hashes.set(at, chapterHash(s));
    const { was: _was, ...story } = s;
    out.stories.push({ ...story, slug: at });
  }
  return out;
}
