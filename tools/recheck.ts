/* The re-check queue of "Where the trail stops", and logging a re-check once it is done.

   npx tsx tools/recheck.ts [--list 9-continental] [--verdict open-good] [--older-than 180] [--person <id>] [--limit 50]
       prints the queue as JSON: every `recheck` item of every wall, the wall checked longest ago first:
       [{ person_id, name, list, verdict, last_checked, days_since, item, what, url, news_would_be }]

   npx tsx tools/recheck.ts --mark <person_id> --result "Still nothing: no Voss in the new baptism index"
                            [--outcome nothing|found|partial|blocked|sign-in|not online] [--item 2]
                            [--where "…"] [--how "…"] [--url https://…] [--date YYYY-MM-DD]
       appends a dated entry to that person's `searched` list in the research/_walls/<list>.json that holds
       them and sets `last_checked`. --item names which re-check item was run (its number in the queue): the
       entry then takes its place and link from that item. Without --outcome the entry is "nothing" when the
       result text begins "nothing", "still nothing" or "no ", and "found" otherwise.

   This is the one tool that writes research files, and it writes only inside the walls folder
   (<workspace>/research/_walls, or the folder FH_WALLS names; the workspace is FH_WORKSPACE or the default of tools/lib/workspace.ts). It rewrites one list file at a time, through a temporary
   file in the same folder, and refuses a list file that is not complete JSON (someone is still writing it). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as W from './walls.ts';
import { isEntryScript } from './lib/run.ts';
import { workspaceDir } from './lib/workspace.ts';
import type { WallInput, WallSearchInput, WallsFile } from './lib/types.ts';

const wallsDir = (): string => (process.env.FH_WALLS ? path.resolve(process.env.FH_WALLS) : path.join(workspaceDir([]), 'research/_walls'));
const today = (): string => new Date().toISOString().slice(0, 10);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export interface QueueOptions {
  list?: string;
  verdict?: string;
  /** days */
  olderThan?: number;
  person?: string;
  limit?: number;
  today?: string;
}
export interface QueueItem {
  person_id: string;
  name: string;
  list: string;
  verdict: string;
  last_checked: string;
  days_since: number | null;
  item: number;
  what: string;
  url: string;
  news_would_be: string;
}
export interface MarkEntry {
  /** what the re-check found (required) */
  result?: string;
  outcome?: string;
  /** which re-check item was run: its number in the queue */
  item?: number | string;
  where?: string;
  how?: string;
  url?: string;
  date?: string;
}
/* a list file that does hold a list of walls */
type ListFile = WallsFile & { walls: WallInput[] };
const hasWalls = (F: WallsFile | null): F is ListFile => !!F && Array.isArray(F.walls);
export interface MarkResult { file: string; person_id: string; entry: Required<WallSearchInput>; last_checked: string }

/* → the queue, oldest check first. opts: {list, verdict, olderThan (days), person, limit, today} */
export function queue(dir: string, opts: QueueOptions = {}): QueueItem[] {
  const now = Date.parse(opts.today || today()), out: QueueItem[] = [];
  for (const L of W.readLists(dir)) {
    if (opts.list && L.list !== opts.list) continue;
    for (const w of L.walls) {
      if (!w || !str(w.person_id) || (opts.person && w.person_id !== opts.person)) continue;
      const verdict = W.verdictId(w.verdict) || '';
      if (opts.verdict && verdict !== opts.verdict) continue;
      const last = /^\d{4}-\d{2}-\d{2}$/.test(str(w.last_checked)) ? str(w.last_checked) : '';
      const days = last ? Math.floor((now - Date.parse(last)) / 86400000) : null;
      if (opts.olderThan != null && days != null && days < opts.olderThan) continue;
      (Array.isArray(w.recheck) ? w.recheck : []).forEach((r, i) => {
        if (!r || !str(r.what)) return;
        /* str(w.person_id) was not empty above, so it is a string (and is given as it was written) */
        out.push({ person_id: w.person_id as string, name: str(w.name), list: L.list, verdict, last_checked: last, days_since: days, item: i + 1, what: str(r.what), url: str(r.url), news_would_be: str(r.news_would_be) });
      });
    }
  }
  out.sort((a, b) => (a.last_checked || '0').localeCompare(b.last_checked || '0') || a.person_id.localeCompare(b.person_id) || a.item - b.item);
  return opts.limit ? out.slice(0, opts.limit) : out;
}

/* Logs one re-check. entry: {result (text, required), outcome?, item?, where?, how?, url?, date?}
   → { file, person_id, entry, last_checked }.  Throws with a plain message when it cannot. */
export function mark(dir: string, personId: string, entry: MarkEntry): MarkResult {
  const text = str(entry && entry.result);
  if (!str(personId)) throw new Error('--mark needs a person id');
  if (!text) throw new Error('--result is required: say what the re-check found, including "nothing"');
  const date = str(entry.date) || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) throw new Error('--date must be YYYY-MM-DD');
  let outcome = str(entry.outcome).toLowerCase();
  if (outcome && !W.RESULTS.includes(outcome)) throw new Error(`--outcome must be one of: ${W.RESULTS.join(', ')}`);
  if (!outcome) outcome = /^(still )?(nothing|no\b|none\b)/i.test(text) ? 'nothing' : 'found';
  const root = path.resolve(dir);
  const files = fs.existsSync(root) ? fs.readdirSync(root).filter(f => f.endsWith('.json') && !/^targets-/.test(f) && !f.startsWith('.')).sort() : [];
  const hits: { f: string; file: string; raw: string; F: ListFile; i: number }[] = [];
  for (const f of files) {
    const file = path.join(root, f);
    if (path.dirname(file) !== root) continue; /* only ever a file directly inside the walls folder */
    const raw = fs.readFileSync(file, 'utf8');
    let F: WallsFile | null;
    /* a list file as research wrote it: only `walls` and the one wall that is marked are touched */
    try { F = JSON.parse(raw) as WallsFile | null; } catch {
      if (raw.includes(JSON.stringify(personId))) throw new Error(`${f} names ${personId} but is not complete JSON (still being written?). Nothing was changed; try again in a moment.`);
      continue;
    }
    const i = hasWalls(F) ? F.walls.findIndex(w => w && w.person_id === personId) : -1;
    if (hasWalls(F) && i >= 0) hits.push({ f, file, raw, F, i });
  }
  if (!hits.length) throw new Error(`No wall for "${personId}" in ${root}. The queue (npx tsx tools/recheck.ts) lists the ids.`);
  /* in two lists: the one checked last is the one the site shows, so that is the one to carry on */
  hits.sort((a, b) => str(b.F.walls[b.i].last_checked).localeCompare(str(a.F.walls[a.i].last_checked)));
  const { f, file, raw, F, i } = hits[0], w = F.walls[i];
  const item = entry.item != null ? (Array.isArray(w.recheck) ? w.recheck : [])[Number(entry.item) - 1] : null;
  if (entry.item != null && !item) throw new Error(`${personId} has no re-check item ${entry.item}`);
  const added: Required<WallSearchInput> = { date, where: str(entry.where) || (item ? str(item.what) : 're-check'), how: str(entry.how) || (item ? 're-check item ' + entry.item : ''), url: str(entry.url) || (item ? str(item.url) : ''), result: outcome, found: text, by: 're-check' };
  w.searched = Array.isArray(w.searched) ? w.searched : [];
  w.searched.push(added);
  /* when str(w.last_checked) is not empty it is a string, and the comparison is with it as it was written */
  if (!str(w.last_checked) || date > (w.last_checked as string)) w.last_checked = date;
  const indent = (raw.match(/\n([ \t]+)"/) || [])[1] || ' ';
  const tmp = path.join(root, `.${f}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(F, null, indent) + '\n');
  fs.renameSync(tmp, file);
  return { file: f, person_id: personId, entry: added, last_checked: w.last_checked as string };
}

/* → the options by name; --help takes no value */
function parse(argv: string[]): { help: boolean; o: Record<string, string> } {
  const o: Record<string, string> = {};
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument "${a}"`);
    const key = a.slice(2);
    if (key === 'help') { help = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`${a} needs a value`);
    o[key] = value;
  }
  return { help, o };
}

if (isEntryScript(import.meta.url)) {
  try {
    const { help, o } = parse(process.argv.slice(2));
    const known = ['list', 'verdict', 'older-than', 'person', 'limit', 'mark', 'result', 'outcome', 'item', 'where', 'how', 'url', 'date'];
    for (const k of Object.keys(o)) if (!known.includes(k)) throw new Error(`Unknown option --${k}`);
    if (help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^\/\*\s?/, '')); process.exit(0); }
    if (o.mark !== undefined) {
      const done = mark(wallsDir(), o.mark, { result: o.result, outcome: o.outcome, item: o.item, where: o.where, how: o.how, url: o.url, date: o.date });
      console.log(JSON.stringify(done, null, 1));
    } else {
      if (o.result !== undefined) throw new Error('--result goes with --mark <person_id>');
      if (o.verdict && !W.VERDICTS.includes(o.verdict)) throw new Error(`--verdict must be one of: ${W.VERDICTS.join(', ')}`);
      const num = (k: string): number | undefined => { if (o[k] === undefined) return undefined; if (!/^\d+$/.test(o[k])) throw new Error(`--${k} must be a whole number`); return +o[k]; };
      console.log(JSON.stringify(queue(wallsDir(), { list: o.list, verdict: o.verdict, olderThan: num('older-than'), person: o.person, limit: num('limit') }), null, 1));
    }
  } catch (e) { console.error('recheck: ' + (e instanceof Error ? e.message : String(e))); process.exit(1); }
}
