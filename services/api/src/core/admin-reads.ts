/**
 * What the admin pages read by id (docs/spec.md, "The admin pages ask for what they name"): the names of the
 * people and pictures a list or the change log mentions, hidden ones included, and the reads an administrator
 * who is linked to nobody in the tree has no member route for (the picture search, a source). Only the
 * administrators' routes call this.
 */
import type { Db } from '../db/types';
import { selectIn } from '../db/sync';
import { listPictures } from './pictures';
import { searchSources } from './snapshot';
import type { Snapshot } from './snapshot';
import type { Media } from './types';
import { PEOPLE_MAX_BYTES } from './viewer';

/** How many ids one question may name, of each kind. */
export const ADMIN_NAMES_MAX = 100;
/** How many of those who cite a source are named with it: the page only needs how many there are. */
const CITED_NAMED = 100;

export interface AdminName {
  id: string;
  name: string;
  /** Hidden from members: named here all the same, with nothing else about them. */
  hidden: boolean;
  years?: string;
  living?: number | boolean;
  born?: { d?: string };
}
export interface AdminCaption { id: string; caption: string; hidden: boolean }
export interface AdminNames {
  people: AdminName[];
  pictures: AdminCaption[];
  /** The family lines, for the forms that ask for one. */
  branches: { id: string; label: string }[];
}

/** Who and what the ids name. An id that names nobody (removed for good, or mistyped) is left out. */
export async function adminNames(db: Db, snap: Snapshot, people: readonly string[], pictures: readonly string[]): Promise<AdminNames> {
  const out: AdminNames = { people: [], pictures: [], branches: (snap.meta.branches ?? []).map((b) => ({ id: b.id, label: b.label })) };
  const unseen: string[] = [];
  for (const id of new Set(people)) {
    const i = snap.index.pos.get(id);
    if (i === undefined) {
      unseen.push(id);
      continue;
    }
    // as members see them: a field hidden from them stays out of this line too
    const l = snap.index.light[i];
    out.people.push({ id, name: l.name, hidden: false, ...(l.years ? { years: l.years } : {}), ...(l.living ? { living: l.living } : {}), ...(l.born?.d ? { born: { d: l.born.d } } : {}) });
  }
  if (unseen.length) {
    for (const r of await selectIn(db, 'SELECT id, display_name, hidden_at FROM fh.person', 'id', unseen)) out.people.push({ id: String(r.id), name: String(r.display_name), hidden: r.hidden_at !== null });
  }
  const gone: string[] = [];
  for (const id of new Set(pictures)) {
    const m = snap.mediaById.get(id);
    if (m) out.pictures.push({ id, caption: m.caption ?? '', hidden: false });
    else gone.push(id);
  }
  if (gone.length) {
    for (const r of await selectIn(db, 'SELECT id, caption, hidden_at FROM fh.media', 'id', gone)) out.pictures.push({ id: String(r.id), caption: typeof r.caption === 'string' ? r.caption : '', hidden: r.hidden_at !== null });
  }
  return out;
}

/** The pictures members can see, by id or by words, a page at a time: the search of `GET /api/pictures?all=1`. */
export function adminPictures(snap: Snapshot, ask: { q: string; ids: string[] | null; limit: number; offset: number }): { total: number; offset: number; pictures: Media[] } {
  const list = listPictures(snap, { person: null, ancestors: null, kind: '', q: ask.q, ids: ask.ids, all: true, first: [], profile: false, keep: '' });
  const pictures: Media[] = [];
  let bytes = 0;
  for (const m of list.slice(ask.offset, ask.offset + ask.limit)) {
    bytes += Buffer.byteLength(JSON.stringify(m));
    if (pictures.length && bytes > PEOPLE_MAX_BYTES) break;
    pictures.push(m);
  }
  return { total: list.length, offset: ask.offset, pictures };
}

/** One source with its files in page order; null when the record has none of that number. */
export async function adminSource(db: Db, snap: Snapshot, n: number) {
  const source = snap.sourceByN.get(n);
  if (!source) return null;
  const row = (await db.query<Record<string, unknown>>('SELECT held_by, reference FROM fh.source WHERE id = $1', [`s${n}`]))[0] ?? {};
  const cited = snap.citedBy.get(n) ?? [];
  return {
    source: { ...source, heldBy: row.held_by ?? null, reference: row.reference ?? null },
    citedBy: cited.slice(0, CITED_NAMED).map((i) => ({ id: snap.index.people[i].id, name: snap.index.people[i].name })),
    citedCount: cited.length,
    files: (snap.files.get(n) ?? []).map((f) => ({ id: f.id, role: f.role, page: f.page, name: f.name ?? '', type: f.contentType ?? '', bytes: f.bytes })),
  };
}

export const adminSources = (snap: Snapshot, ask: { q: string; limit: number; offset: number }) => searchSources(snap, ask);
