/**
 * "Where the trail stops": the file kept for every end of line (docs/spec.md, same title).
 *
 * The files are built data (`data/walls.json`, in the snapshot). What the site adds is the report of
 * a re-check: someone ran one of a wall's `recheck` items again and says what came of it, including
 * "still nothing", which is a useful answer. That report is an ordinary suggestion made through
 * `deps.suggestions.create` with `wallId`, so sources are required, the research-scope gate applies
 * with no bypass, and an admin approves it before research takes it into the wall's file.
 *
 * A re-check report is a suggestion carrying the wall's id (`fh.suggestion.wall_id`).
 */
import type { Snapshot, TreeService } from './snapshot';
import type { Suggestion, SuggestionService } from './suggestions';
import { SuggestionError, ownerView } from './suggestions';
import type { SessionUser, Wall, WallCounts } from './types';
import { SEARCH_RESULTS, WALL_VERDICTS } from './types';
import { asText, isId, isPlainObject } from './validate';
import { queryWords, searchText, textMatches } from './tree';

export const WALLS_DEFAULT_LIMIT = 500;
export const WALLS_MAX_LIMIT = 1000;

/** A wall as a line in a list: who, where, the verdict and how much has been tried. */
export interface WallBrief {
  id: string;
  name: string;
  years: string;
  rel: string;
  status: string;
  group: string;
  gen?: number;
  possible?: number;
  area: string;
  place: string;
  verdict: string;
  last_checked: string;
  stale?: 1;
  /** Searches logged, and how many of them found nothing. */
  searched: number;
  nothing: number;
  recheck: number;
}

export interface WallListParams {
  verdict?: string;
  branch?: string;
  /** Only walls whose verdict is one of the two "open" ones. */
  open?: boolean;
  /** Only walls not checked for six months. */
  stale?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}

export function wallBrief(w: Wall): WallBrief {
  const out: WallBrief = {
    id: w.id,
    name: w.name,
    years: w.years ?? '',
    rel: w.rel ?? '',
    status: w.status ?? '',
    group: w.group ?? '',
    area: w.area ?? '',
    place: w.where?.place ?? '',
    verdict: w.verdict,
    last_checked: w.last_checked ?? '',
    searched: (w.searched ?? []).length,
    nothing: (w.searched ?? []).filter((s) => s.result === 'nothing').length,
    recheck: (w.recheck ?? []).length,
  };
  if (typeof w.gen === 'number') out.gen = w.gen;
  if (typeof w.possible === 'number') out.possible = w.possible;
  if (w.stale) out.stale = 1;
  return out;
}

/** Pure: the filtered list, in the built order (branch, then place). `counts` describe every wall, not the filter. */
export function listWalls(snap: Snapshot, params: WallListParams = {}): { built: string; counts: WallCounts; total: number; walls: WallBrief[] } {
  const all = snap.walls?.walls ?? [];
  const counts = snap.walls?.counts ?? { total: 0, open: 0, stale: 0, verdict: {}, branch: {} };
  const words = params.q ? queryWords(params.q) : [];
  const hit = all.filter(
    (w) =>
      (!params.verdict || w.verdict === params.verdict) &&
      (!params.branch || w.group === params.branch) &&
      (!params.open || w.verdict.startsWith('open')) &&
      (!params.stale || w.stale === 1) &&
      (!words.length || textMatches(searchText(`${w.name} ${w.where?.place ?? ''} ${w.where?.now ?? ''} ${w.area ?? ''}`), words)),
  );
  const limit = Math.min(WALLS_MAX_LIMIT, Math.max(1, Math.trunc(params.limit ?? WALLS_DEFAULT_LIMIT)));
  const offset = Math.max(0, Math.trunc(params.offset ?? 0));
  return { built: snap.walls?.built ?? '', counts, total: hit.length, walls: hit.slice(offset, offset + limit).map(wallBrief) };
}

/** A re-check report as the caller may see it: their own and approved ones, for admins all of them. */
export type RecheckReportView = Omit<Suggestion, 'patch' | 'decidedBy' | 'by'> & { by: string; mine: boolean };

export interface WallService {
  /** The wall with the re-check reports the caller may see. Null when that person has no wall. */
  get(user: SessionUser, id: string): Promise<{ wall: Wall; reports: RecheckReportView[] } | null>;
  /**
   * Files the result of a re-check as a pending suggestion carrying `wallId`.
   * Throws SuggestionError: 404 not_found, 400 invalid_recheck, and everything `suggestions.create` refuses.
   */
  report(user: SessionUser, id: string, body: unknown, opts?: { via?: 'web' | 'mcp'; files?: () => Promise<unknown[]>; dryRun?: boolean }): Promise<Suggestion>;
}

const OUTCOME_WORDS: Record<string, string> = { found: 'something found', nothing: 'still nothing', partial: 'part of an answer', blocked: 'blocked', 'sign-in': 'needs a sign-in', 'not online': 'not online' };

export function createWallService(deps: { tree: TreeService; suggestions: SuggestionService; log?: (event: string, fields?: Record<string, unknown>) => void }): WallService {
  const { tree, suggestions } = deps;
  const bad = (message: string): never => {
    throw new SuggestionError(400, 'invalid_recheck', message);
  };

  return {
    async get(user, id) {
      if (!isId(id)) return null;
      const wall = (await tree.get()).wallById.get(id);
      if (!wall) return null;
      // re-check reports are the suggestions that carry this wall's id
      const reports: RecheckReportView[] = [];
      for (const s of await suggestions.listFor({ wallId: id }, 50)) {
        const mine = s.by.sub === user.sub;
        if (!mine && !user.isAdmin && s.status !== 'approved') continue;
        const { by, ...rest } = ownerView(s);
        // what an administrator wrote when deciding it is for the one who sent it
        if (!mine && !user.isAdmin) delete rest.note;
        reports.push({ ...rest, by: by.name, mine });
      }
      return { wall, reports };
    },

    async report(user, id, body, opts) {
      const wall = isId(id) ? (await tree.get()).wallById.get(id) : undefined;
      if (!wall) throw new SuggestionError(404, 'not_found', 'There is no end-of-line file for that person.');
      if (!isPlainObject(body)) return bad('The report must be a JSON object.');
      let outcome = 'nothing';
      if (body.outcome !== undefined && body.outcome !== null && body.outcome !== '') {
        if (typeof body.outcome !== 'string' || !(SEARCH_RESULTS as readonly string[]).includes(body.outcome)) return bad(`outcome must be one of: ${SEARCH_RESULTS.join(', ')}.`);
        outcome = body.outcome;
      }
      const result = asText(body.result, { min: 3, max: 3000, multiline: true });
      if (result === null) return bad('Say what the re-check showed, in 3 to 3,000 characters. “Still nothing” with what you searched is a good answer.');
      let item: { what: string; url?: string } | undefined;
      if (body.item !== undefined && body.item !== null && body.item !== '') {
        const n = typeof body.item === 'number' ? body.item : Number.NaN;
        const found = Number.isInteger(n) ? (wall.recheck ?? [])[n - 1] : undefined;
        if (!found) return bad('item must be the number of one of this wall’s re-check items (1 for the first).');
        item = found;
      }
      const extra = body.details === undefined || body.details === null || body.details === '' ? '' : asText(body.details, { max: 6000, multiline: true });
      if (extra === null) return bad('The details can be at most 6,000 characters.');
      const details = [item ? `Re-check: ${item.what}${item.url ? ` (${item.url})` : ''}` : 'A re-check of this end of line', `Result (${OUTCOME_WORDS[outcome] ?? outcome}): ${result}`, extra].filter(Boolean).join('\n\n');
      const made = await suggestions.create(
        user,
        { personId: id, kind: outcome === 'found' || outcome === 'partial' ? 'addition' : 'other', summary: `Re-check of ${wall.name}: ${OUTCOME_WORDS[outcome] ?? outcome}`.slice(0, 300), details, sources: body.sources, attachments: body.attachments },
        { via: opts?.via ?? 'web', ...(opts?.files ? { files: opts.files } : {}), ...(opts?.dryRun ? { dryRun: true } : {}), wall: { id, what: item?.what, url: item?.url, outcome, result, notes: extra } },
      );
      if (!opts?.dryRun) deps.log?.('wall_recheck_reported', { outcome, via: made.via });
      return made;
    },
  };
}

export { WALL_VERDICTS };
