/**
 * The life story in the database (core/narrative.ts has the markdown itself).
 *
 * `fh.person.narrative` is the document. `summary` and `biography` stay as its old form, so that
 * everything that reads them goes on working: for a story changed on the site they are derived from
 * the document, for one the research wrote they are the research's own words. A row whose column is
 * still empty reads as the document composed from the two.
 *
 * A story changed on the site is marked `narrative` in `site_fields`, and `fh.person.narrative_research`
 * keeps what the research says instead, once it says something new. Marks `summary` and `bio` are
 * from before the document (migration 010); the next write of the story, on the site, folds them
 * into the one mark.
 */
import { composeNarrative, deriveParagraphs, deriveSummary, mergeNarrative } from '../core/narrative';
import type { Person } from '../core/types';
import { canonical } from './records';
import { marksOf } from './site-fields';
import type { SiteMarks } from './site-fields';
import type { Plan } from './sync';
import { selectIn } from './sync';
import type { Queryable, Row } from './types';

const TEXT_MARKS = ['narrative', 'summary', 'bio'] as const;
export const isTextMark = (key: string): boolean => (TEXT_MARKS as readonly string[]).includes(key);
export const storyEdited = (marks: SiteMarks): boolean => TEXT_MARKS.some((k) => marks[k]);

const paragraphsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const composed = (summary: unknown, bio: unknown): string => composeNarrative(typeof summary === 'string' ? summary : null, paragraphsOf(bio));

/** The document a row reads as (undefined: none). What an administrator hid is left out of it. */
export function servedNarrative(stored: unknown, summary: unknown, bio: unknown, hidden?: ReadonlySet<string>): string | undefined {
  if (hidden?.has('summary') || hidden?.has('bio')) return composed(hidden.has('summary') ? null : summary, hidden.has('bio') ? null : bio) || undefined;
  return (typeof stored === 'string' && stored ? stored : composed(summary, bio)) || undefined;
}

/** The people `servedNarrative` has a document for. The texts themselves are read only where the answer hangs on them. */
export async function peopleWithStory(q: Queryable, hidden: ReadonlyMap<string, ReadonlySet<string>>): Promise<Set<string>> {
  const parted = [...hidden].filter(([, fields]) => fields.has('summary') || fields.has('bio')).map(([id]) => id);
  const out = new Set((await q.query<{ id: string }>("SELECT id FROM fh.person WHERE hidden_at IS NULL AND narrative <> ''")).map((r) => r.id));
  const texts = [
    ...(await q.query<Row>("SELECT id, narrative, summary, biography FROM fh.person WHERE hidden_at IS NULL AND (narrative IS NULL OR narrative = '') AND (summary IS NOT NULL OR biography IS NOT NULL)")),
    ...(parted.length ? await selectIn<Row>(q, 'SELECT id, narrative, summary, biography FROM fh.person', 'id', parted, 'AND hidden_at IS NULL') : []),
  ];
  for (const r of texts) {
    const id = String(r.id);
    if (servedNarrative(r.narrative, r.summary, r.biography, hidden.get(id)) === undefined) out.delete(id);
    else out.add(id);
  }
  return out;
}

type Texts = Pick<Person, 'summary' | 'bio' | 'narrative'>;
const differ = (a: unknown, b: unknown): boolean => canonical(a ?? null) !== canonical(b ?? null);
export const sameTexts = (a: Texts, b: Texts): boolean => TEXT_MARKS.every((k) => !differ(a[k], b[k]));

function setTexts(p: Person, texts: Texts): void {
  for (const k of TEXT_MARKS) delete p[k];
  if (texts.summary !== undefined) p.summary = texts.summary;
  if (texts.bio !== undefined) p.bio = texts.bio;
  if (texts.narrative !== undefined) p.narrative = texts.narrative;
}

/**
 * Brings the three texts of a record about to be written into line (in place), for every writer but
 * the import. A writer of the document gives `narrative` ('' takes it away) and the old form follows;
 * a writer of the old form (the record editor, a suggestion, an undo of an older change) changes
 * `summary` or `bio`, and the document takes the change, keeping the blocks it does not touch.
 */
export function reconcileTexts(was: Person | null, p: Person): void {
  let document: string;
  if (p.narrative !== undefined && p.narrative !== was?.narrative) document = p.narrative;
  else if (differ(p.summary, was?.summary) || differ(p.bio, was?.bio)) document = mergeNarrative(was ? (was.narrative ?? composed(was.summary, was.bio)) : '', p.summary, p.bio);
  else {
    if (was?.narrative !== undefined) p.narrative = was.narrative;
    return;
  }
  const summary = deriveSummary(document);
  const bio = deriveParagraphs(document);
  setTexts(p, { ...(summary !== null ? { summary } : {}), ...(bio.length ? { bio } : {}), ...(document.trim() ? { narrative: document } : {}) });
}

/**
 * The document as the research had it before the site first changed the story ('' when it had none;
 * undefined when it is not kept, or when the story was never changed and `current` is the research's).
 */
function beforeTheSite(marks: SiteMarks, current: Texts): string | undefined {
  if (marks.narrative) return 'was' in marks.narrative ? String(marks.narrative.was ?? '') : undefined;
  if ((['summary', 'bio'] as const).some((k) => marks[k] && !('was' in (marks[k] as object)))) return undefined;
  return composed(marks.summary ? marks.summary.was : current.summary, marks.bio ? marks.bio.was : current.bio);
}

/** The marks after a write on the site that changed the story: one mark, `narrative`, or none when the research's story is back. */
export function foldTextMarks(stored: SiteMarks, next: SiteMarks, was: Person, now: Person, by: { at: string | null; by: string | null; keepValues?: boolean }): SiteMarks {
  if (sameTexts(was, now)) return next;
  const { narrative: _n, summary: _s, bio: _b, ...rest } = next;
  const base = storyEdited(stored) ? beforeTheSite(stored, was) : (was.narrative ?? '');
  if (base !== undefined && base === (now.narrative ?? '')) return rest;
  return { ...rest, narrative: { at: by.at, by: by.by, ...(base !== undefined && by.keepValues !== false ? { was: base || null } : {}) } };
}

export interface ImportedStory {
  /** What the record is to hold. */
  texts: Texts;
  /** The research's own document, when it says something new that the site's does not (fh.person.narrative_research). */
  rival: string | null;
  /** How many of the site's texts were kept against the research's. */
  kept: number;
  /** The research's summary or paragraphs, where they moved on: kept beside the page as rival values. */
  alternates: { key: 'summary' | 'bio'; research: unknown; site: unknown }[];
}

/**
 * The story of a person changed on the site, as an import keeps it. `current`: the record as stored;
 * `column`: the narrative column itself. Before the first run after migration 010 the column is empty
 * and the marks are `summary` and `bio`: what the site changed is its own, the rest is the research's,
 * and together they make the document. From then on the whole document is the site's.
 */
export function importedStory(research: Person, current: Person, marks: SiteMarks, column: unknown): ImportedStory {
  const whole = !!marks.narrative || typeof column === 'string';
  const summary = whole || marks.summary ? current.summary : research.summary;
  const bio = whole || marks.bio ? current.bio : research.bio;
  const narrative = whole ? current.narrative : composed(summary, bio) || undefined;
  const texts: Texts = { ...(summary !== undefined ? { summary } : {}), ...(bio !== undefined ? { bio } : {}), ...(narrative !== undefined ? { narrative } : {}) };
  const theirs = composed(research.summary, research.bio);
  // what the research had when the site changed it; a part taken from the research just now is not news
  const base = beforeTheSite(marks, whole ? current : research);
  const rival = base !== undefined && theirs !== base && theirs !== (narrative ?? '') ? theirs || null : null;

  const out: ImportedStory = { texts, rival, kept: 0, alternates: [] };
  // each part in one spelling, so that only a difference in what it says counts
  const said = (key: 'summary' | 'bio', v: unknown): string => (key === 'summary' ? composed(v, null) : composed(null, v));
  for (const key of ['summary', 'bio'] as const) {
    const mark = marks[key];
    if (!marks.narrative && !mark) continue;
    const r = research[key];
    const s = texts[key];
    if (said(key, r) !== said(key, s)) out.kept++;
    const before = marks.narrative ? (base === undefined ? undefined : key === 'summary' ? deriveSummary(base) : deriveParagraphs(base)) : mark && 'was' in mark ? mark.was : undefined;
    if (before !== undefined && r !== undefined && said(key, r) !== said(key, before) && said(key, r) !== said(key, s)) out.alternates.push({ key, research: r, site: s });
  }
  return out;
}

/** For a removal for good: what the person row keeps of the story's earlier words goes (the marks stay, without them). */
export async function forgetStory(q: Queryable, personId: string): Promise<void> {
  const marks = marksOf((await q.query<Row>('SELECT site_fields FROM fh.person WHERE id = $1', [personId]))[0]?.site_fields);
  for (const k of TEXT_MARKS) if (marks[k]) delete marks[k].was;
  await q.execute('UPDATE fh.person SET narrative_research = NULL, site_fields = $2 WHERE id = $1', [personId, Object.keys(marks).length ? marks : null]);
}

/** The import's pass over every row the record's writer did not write: an empty narrative column is filled. Returns how many. */
export async function planNarrativeSweep(q: Queryable, plan: Plan, written: ReadonlySet<string>, at: string): Promise<number> {
  const rows = await q.query<Row>('SELECT id, summary, biography FROM fh.person WHERE narrative IS NULL AND (summary IS NOT NULL OR biography IS NOT NULL)');
  let filled = 0;
  for (const row of rows) {
    const id = String(row.id);
    const document = written.has(id) ? '' : composed(row.summary, row.biography);
    if (!document) continue;
    filled++;
    plan.statement('UPDATE fh.person SET narrative = $2, updated_at = $3 WHERE id = $1', [id, document, at], 1);
  }
  return filled;
}
