/**
 * Share links: https://<site>/s/<token>, made by a member for a person, a story or a place to visit.
 *
 * For PREVIEW_MS after it is made, whoever holds the link (a messaging app drawing its preview, above
 * all) can read three things about the target without signing in: a title, a line and a picture. After
 * that, or once it is stopped, or while the target is hidden, the link says what the site's own address
 * says and nothing else. Reading the target itself always takes a sign-in: for a member the link is a
 * pointer (`resolve`) for as long as the target is in the record.
 *
 * The rule that matters here: without a sign-in, a link that shows nothing cannot be told apart from one
 * that never existed. So `preview` answers null for every such case alike, the routes have one answer for
 * null (routes/shares.ts), and nothing about the case is logged with it.
 *
 * Only the token's SHA-256 is kept (`fh.share_link.token_hash`), and lookups are by it alone.
 */
import { randomBytes } from 'node:crypto';
import type { AppConfig, Logger } from '../deps';
import type { Db } from '../db/types';
import type { ImageProcessor, KV } from '../ports';
import { HttpError } from '../http';
import { writeAudit } from './audit';
import { PERSON_LINK_RE } from './blocks';
import { CONTROL, deriveSummary, parseInline } from './narrative';
import { allowToday } from './rate';
import type { Snapshot, TreeService } from './snapshot';
import { mediaName } from './snapshot';
import { hashToken, newToken } from './tokens';
import type { SessionUser } from './types';
import { isId } from './validate';
import { currentStorySlug } from '../db/story-moves';

/** How long a preview is open. The one place it is set. */
export const PREVIEW_HOURS = 4;
const PREVIEW_MS = PREVIEW_HOURS * 3600_000;
export const SHARES_PER_DAY = 30;
export const DESCRIPTION_MAX = 200;
const TITLE_MAX = 120;

export const SHARE_KINDS = ['person', 'story', 'place'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/** A token as `newToken('')` makes one: 32 random bytes. It has no `fh?_` prefix, so it can never pass for a bearer token. */
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** What an outsider sees of the target. `picture`: a file under media/, or null when it has none of its own (its card is words alone). */
interface Preview {
  title: string;
  description: string;
  picture: string | null;
}

export interface ShareMade {
  id: string;
  /** The only time the token is given. */
  url: string;
  previewUntil: string;
  /** `image`: whether the card has a picture of the target's own beside the words. */
  preview: { title: string; description: string; image: boolean };
}

export interface ShareListed {
  id: string;
  kind: ShareKind;
  targetId: string;
  title: string;
  created: string;
  previewUntil: string;
}

export interface ShareService {
  /** Throws HttpError: 400 bad_request, 404 not_found, 429 too_many_shares. */
  create(user: SessionUser, body: Record<string, unknown>): Promise<ShareMade>;
  /** Ends a preview at once. Null: no such link, or it is another member's (an administrator may stop any). */
  stop(user: SessionUser, id: string): Promise<{ id: string; previewUntil: string } | null>;
  /** The member's own links whose preview is open. */
  listOpen(user: SessionUser): Promise<ShareListed[]>;
  /** For a signed-in member, whether or not the preview is open: where the link leads. */
  resolve(token: string): Promise<{ kind: ShareKind; id: string; path: string } | null>;
  /** For anyone. Null for every link that shows nothing, whatever the reason. */
  preview(token: string): Promise<Preview | null>;
  /** For anyone: the target's card, a JPEG of 1200×630. Null: the site's card, for every reason alike. */
  picture(token: string): Promise<Uint8Array | null>;
}

// ---------------------------------------------------------------------------------------------
// the words
// ---------------------------------------------------------------------------------------------

// (none of these reaches past the next opening of its own kind: a text of thousands left open is still read once)
const TAGS = /<\/?(?:b|i|em|strong)\b[^<>]*>/gi;
const CONTROLS = new RegExp(CONTROL.source, 'g');

/** One line of plain words: no tags, no marks (emphasis, links, people, notes), no addresses of links, no control characters. */
export function plainWords(text: string): string {
  const s = text
    .replace(TAGS, '')
    .replace(/\[\^(?:[^[\]]|\[(?!\^))*\]/g, '') // a source mark
    .replace(PERSON_LINK_RE, '$2') // a person: [[id|name]]
    .replace(/ \(https?:\/\/[^\s)]*\)/gi, '') // how deriveSummary spells a link: its words, then its address
    .replace(/^\s*#+\s+/, '');
  return parseInline(s).map((x) => x.c).join('').replace(/\s+/g, ' ').replace(CONTROLS, '').trim();
}

/** At most `max` characters, cut at a word, with an ellipsis when something was left out. */
export function cutAtWord(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max - 1);
  // the cut fell between two words, or inside one (which goes, unless it is all there is)
  const at = s[max - 1] === ' ' ? head.length : head.lastIndexOf(' ');
  return `${(at > 0 ? head.slice(0, at) : head).replace(/[\ud800-\udbff]$/, '').replace(/[\s,;:.\u2013\u2014-]+$/, '')}…`;
}

/** Words that end in a full stop without ending a sentence: initials, titles, "c. 1830", "Co. A". */
const SHORT = /(?:^|[\s("“‘])(?:\p{Lu}|(?:\p{Lu}\.)+\p{Lu}|St|Ste|Mt|Ft|Mr|Mrs|Ms|Dr|Rev|Hon|Capt|Col|Gen|Lt|Sgt|Maj|Cpl|Pvt|Jr|Sr|Co|Cos|No|Nos|Vol|vol|pp?|ca?|b|d|abt|bef|aft|bp)\.$/u;

export function firstSentence(s: string): string {
  for (const m of s.matchAll(/[.!?…]["”’)]*(?=\s+["“‘(]?[\p{Lu}\d])/gu)) {
    const upTo = s.slice(0, m.index + m[0].length);
    if (!SHORT.test(upTo)) return upTo;
  }
  return s;
}

// ---------------------------------------------------------------------------------------------
// the targets
// ---------------------------------------------------------------------------------------------

/** Slugs that are pages under /stories: such a story is written out in full (web/src/nav-core.ts STORY_WORDS). */
const STORY_WORDS = new Set(['places', 'write', 'story']);

/** The target as the family sees it now, or null: the snapshot holds nothing hidden and nothing that waits for review. */
function targetOf(snap: Snapshot, kind: ShareKind, id: string): { title: string; path: string } | null {
  if (kind === 'person') {
    const i = snap.index.pos.get(id);
    if (i === undefined) return null;
    const { name, years } = snap.index.people[i];
    // the years as the page shows them: "1890 – 1960", "1975 – now"
    return { title: years ? `${name} (${years})` : name, path: `/people/${encodeURIComponent(id)}` };
  }
  if (kind === 'story') {
    const s = snap.storyBySlug.get(id);
    return s ? { title: s.title, path: `/stories/${STORY_WORDS.has(id) ? 'story/' : ''}${encodeURIComponent(id)}` } : null;
  }
  const e = snap.visitById.get(id);
  return e ? { title: e.title, path: '/stories/places' } : null;
}

/**
 * The file the target's card is made from. A person's is the whole picture their portrait was cut from, else the
 * cut-out itself. Every name is one the site serves to the family (`mediaFiles`: approved and not hidden).
 */
function pictureOf(snap: Snapshot, kind: ShareKind, id: string): string | null {
  const ofMedia = (mediaId: string | undefined): string | undefined => (mediaId === undefined ? undefined : snap.mediaById.get(mediaId)?.file);
  let file: string | undefined;
  if (kind === 'person') {
    const portrait = snap.index.people[snap.index.pos.get(id) ?? -1]?.photo;
    // the whole picture only when the person is alone in it: a portrait cut from a group shows that person, not the group
    const whole = portrait ? snap.media.find((m) => m.avatar === portrait) : undefined;
    file = portrait && (whole && (whole.people ?? []).length <= 1 ? whole.file : portrait);
  } else file = kind === 'story' ? ofMedia(snap.storyBySlug.get(id)?.hero) : ofMedia(snap.visitById.get(id)?.media);
  const name = mediaName(file);
  return name && snap.mediaFiles.has(name) ? name : null;
}

const isKind = (v: unknown): v is ShareKind => (SHARE_KINDS as readonly unknown[]).includes(v);
const iso = (v: unknown): string => new Date(v as string | Date).toISOString();

interface LinkRow extends Record<string, unknown> {
  id: string;
  kind: ShareKind;
  target_id: string;
  created_by: string;
  preview_until: Date | string;
  stopped_at: Date | string | null;
}

export function createShareService(deps: { db: Db; kv: KV; tree: TreeService; images?: ImageProcessor; config: AppConfig; now: () => number; log: Logger }): ShareService {
  const { db, kv, tree, config, now, log } = deps;

  /** The id a link points at now: a story that has moved since is followed to its current address. */
  const heldBy = async (kind: ShareKind, id: string): Promise<string> => (kind === 'story' ? ((await currentStorySlug(db, id)) ?? id) : id);

  /** As the page header names the site: the record's own short name, else the deployment's ('' with neither). */
  const shortName = (snap: Snapshot): string => ((typeof snap.meta.shortName === 'string' && snap.meta.shortName) || config.siteShortName || '').trim();

  /** What stands under a title that has no line of its own, for every kind alike. */
  const familyLine = (snap: Snapshot): string => {
    const short = shortName(snap).replace(/^the\s+|\s+family$/gi, '');
    return short ? `On the ${short} family site` : 'On the family site';
  };

  async function describe(snap: Snapshot, kind: ShareKind, id: string): Promise<string> {
    let text = '';
    if (kind === 'person') {
      const person = (await tree.person(id))?.person;
      text = plainWords(deriveSummary(person?.narrative) ?? person?.summary ?? '');
    } else if (kind === 'story') text = plainWords(snap.storyBySlug.get(id)?.dek ?? '');
    else {
      const e = snap.visitById.get(id);
      // where it is, written as on its card
      const town = [e?.town, e?.region !== e?.country ? e?.region : '', e?.country !== 'United States' ? e?.country : ''].filter(Boolean).join(', ');
      const where = plainWords([e?.institution, town].filter(Boolean).join(' · '));
      text = [where, firstSentence(plainWords(e?.what ?? ''))].filter(Boolean).join('. ');
    }
    return cutAtWord(text || familyLine(snap), DESCRIPTION_MAX);
  }

  async function previewOf(snap: Snapshot, kind: ShareKind, id: string): Promise<Preview | null> {
    const target = targetOf(snap, kind, id);
    return target && { title: cutAtWord(plainWords(target.title), TITLE_MAX), description: await describe(snap, kind, id), picture: pictureOf(snap, kind, id) };
  }

  /**
   * The link behind a token whose preview is open: not over, not stopped, and made by an account that is
   * still an active one (a link of an account an administrator disabled or removed shows nothing more).
   */
  async function openLink(token: string): Promise<LinkRow | null> {
    if (!SHARE_TOKEN_RE.test(token)) return null;
    const row = (await db.query<LinkRow & { status: string | null }>('SELECT s.*, a.status FROM fh.share_link s LEFT JOIN fh.account a ON a.id = s.created_by WHERE s.token_hash = $1', [hashToken(token)]))[0];
    return row && row.stopped_at === null && Date.parse(iso(row.preview_until)) > now() && row.status === 'active' ? row : null;
  }

  /** The record as it is this moment: what was hidden a second ago is not shown to an outsider from memory. */
  function freshRecord(): Promise<Snapshot> {
    tree.invalidate();
    return tree.get();
  }

  /** Runs what only an open link gets to. Whatever goes wrong there, the answer is the one for a link that shows nothing. */
  async function shown<T>(token: string, read: (link: LinkRow) => Promise<T | null>): Promise<T | null> {
    const link = await openLink(token);
    if (!link) return null;
    try {
      return await read(link);
    } catch (e) {
      log('share_preview_failed', { name: e instanceof Error ? e.name : 'unknown' });
      return null;
    }
  }

  return {
    async create(user, body) {
      const { kind, id } = body;
      if (!isKind(kind)) throw new HttpError(400, 'bad_request', `kind must be one of ${SHARE_KINDS.join(', ')}.`);
      if (typeof id !== 'string' || !id || id.length > 200) throw new HttpError(400, 'bad_request', 'id: what to share.');
      const preview = await previewOf(await tree.get(), kind, id);
      if (!preview) throw new HttpError(404, 'not_found', 'That is not in the record.');
      if (!(await allowToday(kv, user.sub, 'share', SHARES_PER_DAY, now()))) throw new HttpError(429, 'too_many_shares', `At most ${SHARES_PER_DAY} share links can be made in a day. Carry on tomorrow.`);

      const token = newToken('');
      const link = { id: `sh-${randomBytes(9).toString('base64url')}`, at: iso(new Date(now())), until: iso(new Date(now() + PREVIEW_MS)) };
      await db.tx(async (q) => {
        await q.execute('INSERT INTO fh.share_link (id, token_hash, kind, target_id, created_by, preview_until, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)', [link.id, hashToken(token), kind, id, user.sub, link.until, link.at]);
        await writeAudit(q, now(), user, { action: 'share-created', target: link.id, reason: '', detail: { kind, id } });
      });
      log('share_created', { kind });
      return { id: link.id, url: `${config.siteOrigin}/s/${token}`, previewUntil: link.until, preview: { title: preview.title, description: preview.description, image: preview.picture !== null } };
    },

    async stop(user, id) {
      if (!isId(id)) return null;
      const row = (await db.query<LinkRow>('SELECT * FROM fh.share_link WHERE id = $1', [id]))[0];
      if (!row || (row.created_by !== user.sub && !user.isAdmin)) return null;
      const at = iso(new Date(now()));
      const stopped = await db.tx(async (q) => {
        const n = await q.execute('UPDATE fh.share_link SET preview_until = $2, stopped_at = $2, stopped_by = $3, updated_at = $2 WHERE id = $1 AND stopped_at IS NULL AND preview_until > $2', [id, at, user.sub]);
        if (n) await writeAudit(q, now(), user, { action: 'share-stopped', target: id, reason: '', detail: { kind: row.kind, id: row.target_id } });
        return n > 0;
      });
      if (stopped) log('share_stopped', { kind: row.kind });
      // one that was over already ended when it ended
      return { id, previewUntil: stopped ? at : iso((await db.query<LinkRow>('SELECT * FROM fh.share_link WHERE id = $1', [id]))[0].preview_until) };
    },

    async listOpen(user) {
      const rows = await db.query<LinkRow & { created_at: Date }>('SELECT * FROM fh.share_link WHERE created_by = $1 AND preview_until > $2 AND stopped_at IS NULL ORDER BY created_at DESC, id', [user.sub, iso(new Date(now()))]);
      const snap = await tree.get();
      const open = [];
      for (const r of rows) {
        const at = await heldBy(r.kind, r.target_id), target = targetOf(snap, r.kind, at);
        if (target) open.push({ id: r.id, kind: r.kind, targetId: at, title: cutAtWord(plainWords(target.title), TITLE_MAX), created: iso(r.created_at), previewUntil: iso(r.preview_until) });
      }
      return open;
    },

    async resolve(token) {
      if (!SHARE_TOKEN_RE.test(token)) return null;
      const row = (await db.query<LinkRow>('SELECT * FROM fh.share_link WHERE token_hash = $1', [hashToken(token)]))[0];
      const at = row && (await heldBy(row.kind, row.target_id)), target = row && at ? targetOf(await tree.get(), row.kind, at) : null;
      return row && at && target ? { kind: row.kind, id: at, path: target.path } : null;
    },

    preview: (token) => shown(token, async (link) => previewOf(await freshRecord(), link.kind, await heldBy(link.kind, link.target_id))),

    picture: (token) =>
      shown(token, async (link) => {
        const snap = await freshRecord();
        const p = await previewOf(snap, link.kind, await heldBy(link.kind, link.target_id));
        if (!p || !deps.images) return null;
        return deps.images.preview({ kind: 'preview', sourceKey: p.picture && `media/${p.picture}`, words: { site: shortName(snap) || config.siteTitle, title: p.title, description: p.description } });
      }),
  };
}
