/* "Where the trail stops": a file for every end of line (research/_walls/<list>.json → site/data/walls.json).
   Pure functions plus the reader of the folder, called from tools/build.ts and tools/recheck.ts.
   Shapes: research/_walls-brief.md and docs/spec.md, "Where the trail stops". */
import fs from 'node:fs';
import path from 'node:path';
import type { PersonLike, WallCounts, WallList, WallRecord, WallsData, WallsFile, WallWhereInput } from './lib/types.ts';

export const VERDICTS = ['open-good', 'open-offline', 'cold-silent', 'cold-lost', 'unplaced'];
export const VERDICT_LABEL: Record<string, string> = { 'open-good': 'Open: good prospects', 'open-offline': 'Open: needs a record that is not online', 'cold-silent': 'Cold: searched and silent', 'cold-lost': 'Cold: the records do not survive or do not reach back', unplaced: 'Cannot be placed' };
export const ACCESS = ['free online', 'sign-in', 'subscription', 'film or archive only', 'lost', 'unknown'];
export const RESULTS = ['found', 'nothing', 'partial', 'blocked', 'sign-in', 'not online'];
export const STALE_DAYS = 180;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const list = <T>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);
const link = (v: unknown): string => (/^https?:\/\/\S+$/i.test(str(v)) ? str(v) : '');
const day = (v: unknown): string => (/^\d{4}-\d{2}-\d{2}$/.test(str(v)) && !isNaN(Date.parse(str(v))) ? str(v) : '');

/* the brief's five verdicts, however they were typed, as five ids; '' when it is none of them */
export function verdictId(text: unknown): string {
  const t = str(text).toLowerCase();
  if (VERDICTS.includes(t)) return t;
  if (/cannot be placed|can ?not be placed|unplaced/.test(t)) return 'unplaced';
  if (/^open/.test(t)) return /good|prospect/.test(t) ? 'open-good' : /not online|offline|archive|film|needs/.test(t) ? 'open-offline' : 'open-good';
  if (/^cold/.test(t)) return /silent|searched/.test(t) ? 'cold-silent' : 'cold-lost';
  return '';
}
export function accessOf(text: unknown): string {
  const t = str(text).toLowerCase();
  if (ACCESS.includes(t)) return t;
  if (/lost|destroyed|do(es)? not survive/.test(t)) return 'lost';
  if (/free/.test(t)) return 'free online';
  if (/subscri|paid|pay/.test(t)) return 'subscription';
  if (/sign|log ?in|account/.test(t)) return 'sign-in';
  if (/film|archive|record office|in person|library/.test(t)) return 'film or archive only';
  return 'unknown';
}
export function resultOf(text: unknown): string {
  const t = str(text).toLowerCase();
  if (RESULTS.includes(t)) return t;
  if (/^(nothing|none|no\b|not found)/.test(t)) return 'nothing';
  if (/block|captcha|refus/.test(t)) return 'blocked';
  if (/sign|log ?in/.test(t)) return 'sign-in';
  if (/not online|offline/.test(t)) return 'not online';
  if (/partial|part/.test(t)) return 'partial';
  return t ? 'found' : 'nothing';
}

/* Reads every list in the folder. A file that is absent, empty or half-written is skipped with a line in the
   report (the researchers write these while builds run); targets-*.json are work lists, not data.
   → [{ file, list, updated, walls:[raw…] }] */
export function readLists(dir: string, log: (line: string) => void = () => {}): WallList[] {
  if (!fs.existsSync(dir)) return [];
  const out: WallList[] = [];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json') && !/^targets-/.test(x) && !x.startsWith('.')).sort()) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch (e) { const err = e as NodeJS.ErrnoException; log(`walls: ${f} could not be read (${err.code || err.message})`); continue; }
    if (!text.trim()) { log(`walls: ${f} is empty (still being written?); skipped`); continue; }
    let F: WallsFile | null;
    /* written by hand and by research agents: taken as a list file here, and every field of it is checked where it is used */
    try { F = JSON.parse(text) as WallsFile | null; } catch (e) { log(`walls: ${f} is not complete JSON yet (${(e as Error).message.slice(0, 80)}); skipped`); continue; }
    if (!F || typeof F !== 'object' || !Array.isArray(F.walls)) { log(`walls: ${f} has no "walls" list; skipped`); continue; }
    out.push({ file: f, list: str(F.list) || f.replace(/\.json$/, ''), updated: day(F.updated), walls: F.walls });
  }
  return out;
}

/* lists: what readLists gives; people: {id: built person record}; kids: {id: [child ids]};
   placeOf(text) → {label} (the modern region a place belongs to, for grouping) or null; branches: ids in order;
   today: the build date (YYYY-MM-DD).  → { v, built, lists, counts, walls } */
export interface WallsContext {
  /** {id: built person record} */
  people: Record<string, PersonLike>;
  /** {id: [child ids]} */
  kids?: Record<string, string[]>;
  /** the modern region a place belongs to, for grouping */
  placeOf?: (text: string) => { label: string } | null;
  /** branch ids in order */
  branches?: string[];
  /** the build date (YYYY-MM-DD) */
  today?: string;
  canon?: (id: string) => string;
  log?: (line: string) => void;
}

export function buildWalls(lists: WallList[], { people, kids = {}, placeOf = () => null, branches = [], today, canon = x => x, log = () => {} }: WallsContext): WallsData {
  const byId = new Map<string, WallRecord>(), now = Date.parse(today || new Date().toISOString().slice(0, 10));
  for (const L of lists) {
    L.walls.forEach((w, i) => {
      if (!w || typeof w !== 'object') return;
      const pid = canon(str(w.person_id)), p = people[pid];
      if (!p) { log(`walls: ${L.file}: dropped entry ${i + 1}: person ${str(w.person_id) || '(no id)'} is not in the record`); return; }
      const where: WallWhereInput = w.where_when && typeof w.where_when === 'object' ? w.where_when : {};
      let verdict = verdictId(w.verdict);
      if (!verdict) { verdict = where.placed === false ? 'unplaced' : 'open-offline'; log(`walls: ${L.file}: ${pid}: ${str(w.verdict) ? `unrecognised verdict "${str(w.verdict)}"` : 'no verdict yet'}; shown as "${VERDICT_LABEL[verdict]}"`); }
      const last = day(w.last_checked) || list(w.searched).map(s => day(s && s.date)).filter(Boolean).sort().pop() || '';
      const place = str(where.place), area = placeOf(str(where.now) || place) || placeOf(place);
      const via = (kids[pid] || []).map(id => people[id]).filter((c): c is PersonLike => Boolean(c));
      const line = via.filter(c => c.gen != null || c.possible);
      const rec: WallRecord = {
        id: pid, list: L.list, name: p.name, years: p.years || '', rel: p.rel || '', status: p.status || '', group: p.group || '',
        via: (line.length ? line : via).map(c => ({ id: c.id, name: c.name })),
        known: str(w.known),
        where: { place, from: str(where.from), to: str(where.to), then: str(where.then), now: str(where.now), placed: where.placed !== false && !!place },
        area: (area && area.label) || (where.placed === false || !place ? 'Not placed' : 'Elsewhere'),
        records: list(w.records).filter(r => r && str(r.record)).map(r => ({ record: str(r.record), covers: str(r.covers), held_by: str(r.held_by), access: accessOf(r.access), url: link(r.url), note: str(r.note) })),
        searched: list(w.searched).filter(s => s && (str(s.where) || str(s.how) || str(s.found))).map(s => ({ date: day(s.date), where: str(s.where), how: str(s.how), url: link(s.url), result: resultOf(s.result), found: str(s.found), by: str(s.by) }))
          .sort((a, b) => (a.date || '0').localeCompare(b.date || '0')),
        not_yet: list(w.not_yet_searched).filter(r => r && str(r.record)).map(r => ({ record: str(r.record), why: str(r.why), access: accessOf(r.access), where: str(r.where) })),
        /* a candidate is a lead whatever grade was typed: nobody here is a proven parent */
        candidates: list(w.candidates).filter(c => c && str(c.name)).map(c => ({ name: str(c.name), why: str(c.why), grade: 'lead' })),
        verdict, verdict_why: str(w.verdict_why),
        recheck: list(w.recheck).filter(r => r && str(r.what)).map(r => ({ what: str(r.what), url: link(r.url), news_would_be: str(r.news_would_be) })),
        added: list(w.added_this_pass).map(str).filter(Boolean),
        last_checked: last,
      };
      if (p.gen != null && p.gen > 0) rec.gen = p.gen;
      if (p.possible) rec.possible = p.possible;
      if (!last || now - Date.parse(last) > STALE_DAYS * 86400000) rec.stale = 1;
      const prev = byId.get(pid);
      if (prev) {
        const keep = (rec.last_checked || '') >= (prev.last_checked || '') ? rec : prev;
        log(`walls: ${pid} is in ${prev.list} and ${rec.list}; kept the one last checked ${keep.last_checked || 'at an unknown date'} (${keep.list})`);
        byId.set(pid, keep);
      } else byId.set(pid, rec);
    });
  }
  const order = (b: string): number => { const i = branches.indexOf(b); return i < 0 ? branches.length : i; };
  const walls = [...byId.values()].sort((a, b) => order(a.group) - order(b.group) || a.area.localeCompare(b.area) || a.where.place.localeCompare(b.where.place) || (a.gen || 99) - (b.gen || 99) || a.name.localeCompare(b.name));
  const counts: WallCounts = { total: walls.length, open: walls.filter(w => /^open/.test(w.verdict)).length, stale: walls.filter(w => w.stale).length, verdict: {}, branch: {} };
  for (const v of VERDICTS) counts.verdict[v] = walls.filter(w => w.verdict === v).length;
  for (const w of walls) counts.branch[w.group] = (counts.branch[w.group] || 0) + 1;
  return { v: 1, built: today || '', lists: lists.map(L => ({ list: L.list, updated: L.updated, walls: walls.filter(w => w.list === L.list).length })), counts, walls };
}
