/* Merge the baseline tree and every research/<branch>/findings.json of a workspace into the site's data files.
   usage: npx tsx tools/build.ts [--workspace <dir>] [--config <family.config.json>]      (see tools/lib/workspace.ts)
   Reads (in the workspace): research/_baseline/{people,sources}.json, research/<branch>/findings.json,
           research/_overrides.json (optional), research/_actions.json (optional), research/_walls/<list>.json (optional),
           research/_source-numbers.json (the number every source has, for good: tools/ledger.ts; written back),
           photos/manifest.json (optional), stories/*.json (optional; their citations: tools/cite.ts)
   Writes (in the workspace): site/data/{people,sources,media,stories,meta,places,service,visit,actions,walls}.json,
           api-data/copies.json (which saved copy of each source exists; for the API only, never for the static site)
           and research/_merge-report.txt
   Everything that belongs to one family (who is at the root, the branches, who is living) comes from the family config. */
import fs from 'node:fs';
import path from 'node:path';
import * as AC from './actions.ts';
import { citeStory } from './cite.ts';
import { Ledger, LEDGER_FILE } from './ledger.ts';
import * as PL from './places.ts';
import * as SV from './service.ts';
import * as WL from './walls.ts';
import { uniqueMediaIds } from './lib/media-ids.ts';
import { resolve } from './lib/workspace.ts';
/* one reading of a name for the site, the import and this build (the module imports nothing) */
import { composeNarrative } from '../services/api/src/core/narrative.ts';
import { placeWritten } from '../services/api/src/core/washington.ts';
import { isId } from '../services/api/src/core/validate.ts';
import { MEDIA_NAME_RE, MEDIA_NAME_RULE } from '../services/api/src/core/media-name.ts';
import { birthSurnameFromParents, parseName, sameName } from '../services/api/src/core/name-parts.ts';
import type { Side } from './lib/workspace.ts';
import type { ActionsFile, ArchiveIndex, BasePerson, BaseSource, Findings, FindingsSource, HomeEntry, HomesData, JourneyPlace, LinkCheck, MediaItem, Meta, Overrides, PersonRecord,
  PersonStep, PersonTimelineItem, RawPhoto, RejectedClaim, SavedCopy, SourceKey, SourceRecord, Story } from './lib/types.ts';

const WS = resolve();
const ROOT = WS.workspace, CFG = WS.config;
/* The files read here are written by hand and by research agents. Each is taken as the shape it is meant to
   have (tools/lib/types.ts) where it is read, and nothing is refused: the code below fills in what is missing. */
const rd = (f: string): unknown => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const exists = (f: string): boolean => fs.existsSync(path.join(ROOT, f));
const report: string[] = [];
const log = (...a: unknown[]): void => { report.push(a.join(' ')); };
const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/* What must be right for the site to be safe to draw is refused, all of it at once, before anything is written: the
   status of a person, and the ids that become addresses and attributes. The line says which file and what is wrong
   with it, and shows the offending word alone (cut short), never what stands around it. */
const STATUSES = new Set(['confirmed', 'probable', 'lead', 'rejected', 'unknown']);
const faults: string[] = [];
const shown = (v: unknown): string => { const s = JSON.stringify(v) ?? 'nothing'; return s.length > 50 ? s.slice(0, 49) + '…' : s; };
function checkId(file: string, what: string, id: unknown): void { if (!isId(id)) faults.push(`${file}: malformed id of ${what}: ${shown(id)} (letters, digits, "-" and "_" only, at most 80)`); }
/* a picture's id is made from its file's name, so it is longer and may have a dot: the same rule as the API's (routes/pictures.ts) */
function checkPictureId(file: string, what: string, id: unknown): void { if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(id)) faults.push(`${file}: malformed id of ${what}: ${shown(id)} (letters, digits, "-", "_" and "." only, at most 200)`); }
/* A picture whose file has a name the site cannot serve would be left off every page without a word, so it is
   refused here. A record of the manifest names its file, and its portrait, as "p/<name>". */
function checkPictureFile(what: string, file: unknown): void { if (typeof file !== 'string' || !file.startsWith('p/') || !MEDIA_NAME_RE.test(file.slice(2))) faults.push(`photos/manifest.json: ${what}: ${JSON.stringify(file) ?? 'nothing'} is not a picture file the site can use (it is "p/<name>"; ${MEDIA_NAME_RULE})`); }
/* the ready-made images (photos/p), by name; what an operating system leaves in a folder is not one of them */
const readyDir = path.join(ROOT, 'photos/p');
const ready = fs.existsSync(readyDir) ? fs.readdirSync(readyDir).filter(x => !x.startsWith('.') && x !== 'Thumbs.db' && x !== 'desktop.ini').sort() : [];
for (const f of ready) {
  if (!MEDIA_NAME_RE.test(f)) faults.push(`photos/p/${f}: not a file name the site can use (${MEDIA_NAME_RULE})`);
  else if (!fs.lstatSync(path.join(readyDir, f)).isFile()) faults.push(`photos/p/${f}: not a plain file (a link or a folder is not copied)`);
}
function checkStatus(file: string, what: string, status: unknown): void { if (!STATUSES.has(status as string)) faults.push(`${file}: unknown status of ${what}: ${shown(status)} (it is one of ${[...STATUSES].join(', ')})`); }
/* (an entry without an id is passed over, and one without a status keeps the one it has) */
function checkPeople(file: string, people: { id?: string; status?: string }[]): void {
  people.forEach((fp, i) => { if (fp.id) checkId(file, `person ${i + 1}`, fp.id); if (fp.status) checkStatus(file, `person ${i + 1}`, fp.status); });
}
function stopAtFaults(): void { if (faults.length) { console.error('build: nothing was built.\n  ' + [...new Set(faults)].join('\n  ')); process.exit(1); } }
/* table[key] as a plain object is read: a key that is null or missing finds nothing */
const lookup = <T>(table: Record<string, T>, key: string | null | undefined): T | undefined => table[String(key)];

const ROOT_IDS = CFG.rootIds;
const MINORS = new Set(CFG.minors);
/* people the family entered who are living (or not known to be dead): research never replaces their own entry */
const LIVING = new Set(CFG.living);
const BRANCHES = CFG.branches.map((b): [id: string, label: string, side: Side] => [b.id, b.label, b.side]);
/* when a person sits in two branch packets, this branch's record wins */
const OWNER = CFG.owner;

const basePeople = rd('research/_baseline/people.json') as BasePerson[];
const baseSources = rd('research/_baseline/sources.json') as BaseSource[];
const overrides: Overrides = exists('research/_overrides.json') ? rd('research/_overrides.json') as Overrides : {};
/* overrides: { alias: {dupId: keepId}, drop: [ids], patch: {id: {field: value}}, dropBranchPerson: ["branch:id"] } */
const ALIAS = overrides.alias || {};
const canon = (id: string): string => { let n = 0; while (ALIAS[id] && n++ < 5) id = ALIAS[id]; return id; };

/* ---------- sources ---------- */
const sources: (SourceRecord | null)[] = [null];
function kindOf(title: string, url: string): string {
  const t = (title + ' ' + url).toLowerCase();
  if (/obit|legacy\.com|dignitymemorial|echovita|funeral/.test(t)) return 'obituary';
  if (/findagrave|billiongraves|cemetery|headstone|gravestone|burial/.test(t)) return 'headstone';
  if (/census/.test(t)) return 'census';
  if (/will|probate|inventory|estate/.test(t)) return 'probate';
  if (/yearbook|alumni/.test(t)) return 'yearbook';
  if (/wikitree|ancestry|familysearch|geni\.|myheritage|family tree|rootsweb|genealogy\.com/.test(t)) return 'compiled-tree';
  if (/history of|historical|pioneer/.test(t)) return 'county-history';
  if (/newspaper|times|gazette|tennessean|post\b/.test(t)) return 'newspaper';
  return 'other';
}
/* which number each source has (research/_source-numbers.json): a ledger that cannot be kept to stops the build */
const orStop = <T>(read: () => T): T => { try { return read(); } catch (e) { console.error(`build: ${why(e)}`); process.exit(1); } };
const ledger = orStop(() => new Ledger(path.join(ROOT, LEDGER_FILE)));
orStop(() => ledger.baseline(baseSources));
for (let i = 1; i < baseSources.length; i++) {
  const s = baseSources[i]; if (!s) { sources.push(null); continue; }
  sources.push({ n: i, title: s[0], says: s[1] || '', url: s[2] || '', kind: kindOf(s[0], s[2] || ''), checked: 'earlier', from: 'earlier tree' });
}
/* the keys of every research file that lists sources, by "<folder>/<name>": a chapter cites a source by them (tools/cite.ts) */
const sourceFiles = new Map<string, Map<string, number>>();
/* the sources a research file lists, each under its number: the one it has had, else one never used (tools/ledger.ts).
   What is said of a source is the first listing's. Returns the file's own keys with their numbers. */
function addSources(branch: string, file: string, listed: FindingsSource[]): Record<string, number> {
  const numbers = orStop(() => ledger.file(file.replace(/^research\/|\.json$/g, ''), listed)), smap: Record<string, number> = {};
  listed.forEach((s, i) => {
    const n = numbers[i];
    smap[s.key] = n;
    sources[n] ??= { n, title: s.title || '(untitled source)', says: s.says || '', quote: s.quote || '', url: s.url || '',
      kind: s.kind || kindOf(s.title || '', s.url || ''), checked: s.checked || 'snippet', from: branch };
  });
  sourceFiles.set(file.replace(/^research\/|\.json$/g, ''), new Map(Object.entries(smap)));
  return smap;
}

/* ---------- people: start from baseline ---------- */
interface DatePlace { date: string; place: string }
interface WorkSpouse { id: string; married: string }
/* (a date a secondary branch adds is kept as it was written, which may be a bare number) */
interface WorkTimelineItem { date: string | number; text: string; src: number[] }
/* A person while the record is put together. The fields after `placeholder` are worked out by the passes
   further down, each for every person, before the records are written. */
interface WorkPerson {
  id: string;
  name: string;
  sex: string;
  aka: string[];
  born: DatePlace;
  died: DatePlace;
  lived: string;
  buried: { place: string; url: string };
  parents: string[];
  spouses: WorkSpouse[];
  status: string;
  evidence: string;
  summary: string;
  bioHtml: string;
  bio: string;
  timeline: WorkTimelineItem[];
  wall: string;
  changes: string;
  src: number[];
  baseYears: string;
  baseRel: string;
  baseBranch: string | undefined;
  owner: string | null;
  isNew: boolean;
  placeholder?: boolean;
  altParents?: string[];
  leadParents?: string[];
  gen?: number | null;
  rel?: string | null;
  relVia?: string;
  relFallback?: boolean;
  possible?: number;
  steps?: PersonStep[];
  stepGen?: number;
  side?: string | null;
  group?: string;
}
const P = new Map<string, WorkPerson>();
const yearRe = /\b(20[0-2]\d|1\d\d\d|[1-9]\d\d)\b(?![?_xX]|-[?_\s)]|\s*(st|nd|rd|th)\b)/; /* years 100–2029; medieval dates count */
function cleanLoc(s: string | null | undefined): string { return s && !/^(—|unknown|-)$/i.test(s.trim()) ? s.trim() : ''; }
function splitDatePlace(loc: string | null | undefined): DatePlace {
  /* baseline "loc" strings look like "22 Jul 1935, Millbrook, Ohio" or "Unknown" or "Some Co., PA (assumed)" */
  const s = cleanLoc(loc || ''); if (!s) return { date: '', place: '' };
  const m = s.match(/^((?:c\.|bef\.|aft\.|bp\.|bur\.|d\.|b\.)?\s*(?:\d{1,2}\s+)?(?:[A-Z][a-z]{2,8}\.?\s+)?\d{4}(?:[\/–-]\d{2,4})?)(?:,\s*|\s+—\s*|\s*$)(.*)$/);
  if (m) return { date: m[1].trim(), place: m[2].trim() };
  return { date: '', place: s };
}
basePeople.forEach((b, i) => { checkId('research/_baseline/people.json', `person ${i + 1}`, b.id); if (b.conf) checkStatus('research/_baseline/people.json', `person ${i + 1}`, b.conf); });
for (const b of basePeople) {
  const loc = b.loc || [];
  const born = splitDatePlace(loc[0]), died = splitDatePlace(loc[2]);
  if (/^expected\b/i.test(born.place)) born.place = ''; /* a due date is not a birthplace */
  if (/^unknown\b/i.test(born.place)) born.place = '';
  P.set(b.id, {
    id: b.id, name: b.name, sex: 'U', aka: Array.isArray(b.aka) ? b.aka : [], /* the first tree's aka was a string of search keywords (places, relations), not names */
    born, died, lived: cleanLoc(loc[1] || ''), buried: { place: '', url: '' },
    parents: (b.parents || []).slice(), spouses: b.spouse ? [{ id: b.spouse, married: '' }] : [],
    status: b.conf === 'unknown' ? 'probable' : b.conf, evidence: b.ev || '', summary: '',
    bioHtml: b.story || '', bio: '', timeline: [], wall: b.wall || '', changes: '',
    src: (b.src || []).slice(), baseYears: b.years || '', baseRel: b.rel || '', baseBranch: b.branch,
    owner: null, isNew: false, placeholder: b.conf === 'unknown',
  });
}

/* ---------- overlay research findings ---------- */
const branchSummaries: Record<string, string> = {}, openQuestions: Record<string, string[]> = {}, rejected: Record<string, RejectedClaim[]> = {}, rawPhotos: RawPhoto[] = [];
for (const [branch] of BRANCHES) {
  const f = `research/${branch}/findings.json`;
  if (!exists(f)) { log(`[${branch}] no findings.json yet`); continue; }
  let F: Findings; try { F = rd(f) as Findings; } catch (e) { log(`[${branch}] INVALID JSON: ${why(e)}`); ledger.unreadable(); continue; }
  branchSummaries[branch] = F.summary || '';
  openQuestions[branch] = F.open_questions || [];
  rejected[branch] = F.rejected || [];
  checkPeople(f, F.people || []);
  const smap = addSources(branch, f, F.sources || []);
  const mapSrc = (arr?: SourceKey[] | null): number[] => [...new Set((arr || []).map(k => {
    if (typeof k === 'number') return k;
    const m = String(k).match(/^old:(\d+)$/); if (m) return +m[1];
    if (smap[k] != null) return smap[k];
    log(`[${branch}] unknown source key ${k}`); return null;
  }).filter((n): n is number => !!(n && sources[n])))];
  for (const ph of F.photos || []) rawPhotos.push({ ...ph, branch, people: (ph.people || []).map(canon) });
  const dropBP = new Set(overrides.dropBranchPerson || []);
  for (const fp of F.people || []) {
    if (!fp.id || dropBP.has(`${branch}:${fp.id}`)) continue;
    const id = canon(fp.id);
    let p = P.get(id);
    const owns = !p || !OWNER[id] || OWNER[id] === branch;
    if (!p) {
      p = { id, name: fp.name || id, sex: 'U', aka: [], born: { date: '', place: '' }, died: { date: '', place: '' }, lived: '',
        buried: { place: '', url: '' }, parents: [], spouses: [], status: 'probable', evidence: '', summary: '', bioHtml: '',
        bio: '', timeline: [], wall: '', changes: '', src: [], baseYears: '', baseRel: '', baseBranch: '', owner: branch, isNew: true };
      P.set(id, p);
    }
    if (LIVING.has(id) && !p.isNew) { /* living: keep the family's own entry; only take a parent link if we had none */
      if (fp.parents && fp.parents.length) p.parents = [...new Set([...p.parents, ...fp.parents.map(canon)])].slice(0, 2);
      p.owner = p.owner || branch; continue;
    }
    if (p.owner && p.owner !== branch && !owns) {      /* secondary branch: only add what's missing */
      p.src = [...new Set([...p.src, ...mapSrc(fp.src)])];
      for (const t of fp.timeline || []) p.timeline.push({ date: t.date || '', text: t.text || '', src: mapSrc(t.src) });
      if (!p.parents.length && fp.parents && fp.parents.length) p.parents = fp.parents.map(canon);
      continue;
    }
    const prevTimeline = p.owner && p.owner !== branch ? p.timeline : [];
    const prevSrc = p.owner && p.owner !== branch ? p.src : p.src;
    p.owner = branch;
    if (fp.name) p.name = fp.name;
    if (fp.sex && /^[MF]$/.test(fp.sex)) p.sex = fp.sex;
    if (fp.aka && fp.aka.length) p.aka = [...new Set([...(p.aka || []), ...fp.aka])];
    for (const [k, fk] of [['born', 'birth'], ['died', 'death']] as const) {
      const v = fp[fk]; if (v && (v.date || v.place)) p[k] = { date: v.date || '', place: v.place || '' };
    }
    if (fp.burial && (fp.burial.place || fp.burial.url)) p.buried = { place: fp.burial.place || '', url: fp.burial.url || '' };
    if (fp.status === 'rejected') { p.status = 'rejected'; }
    else if (fp.status) p.status = fp.status;
    if (Array.isArray(fp.parents) && (fp.parents.length || fp.status === 'rejected' || /remov|detach|wrong|not the/i.test(fp.changes || ''))) p.parents = fp.parents.map(canon);
    if (Array.isArray(fp.spouses) && fp.spouses.length) {
      const seen = new Map(p.spouses.map(s => [s.id, s]));
      for (const s of fp.spouses) { const sid = canon(s.id); if (!sid) continue; seen.set(sid, { id: sid, married: s.married || seen.get(sid)?.married || '' }); }
      p.spouses = [...seen.values()];
    }
    if (fp.evidence) p.evidence = fp.evidence;
    if (fp.summary) p.summary = fp.summary;
    if (fp.bio && fp.bio.trim().length > 40) { p.bio = fp.bio; }
    if (fp.changes) p.changes = fp.changes;
    p.timeline = [...prevTimeline, ...(fp.timeline || []).map(t => ({ date: String(t.date || ''), text: t.text || '', src: mapSrc(t.src) }))];
    p.src = [...new Set([...mapSrc(fp.src), ...prevSrc])];
  }
}

/* ---------- supplements: family papers, and each branch's later lead-hunting pass (leads.json).
   Same shape as findings.json. For a person already in the record, only the fields given are changed;
   bio_append / note / timeline / src add to what is there. New ids create people. ---------- */
/* a supplement as read, with its own source-key mapper */
interface Applied { F: Findings; ms: (arr?: SourceKey[] | null) => number[]; label: string; photoBranch: string }
function applySupplement(file: string, label: string, photoBranch: string): Applied | undefined {
  if (!exists(file)) return;
  let F: Findings; try { F = rd(file) as Findings; } catch (e) { log(`[${label}] INVALID JSON in ${file}: ${why(e)}`); ledger.unreadable(); return; }
  checkPeople(file, F.people || []);
  const smap = addSources(label, file, F.sources || []);
  const ms = (arr?: SourceKey[] | null): number[] => [...new Set((arr || []).map(k => { const m = String(k).match(/^old:(\d+)$/); return m ? +m[1] : smap[k]; }).filter((n): n is number => !!(n && sources[n])))];
  for (const ph of F.photos || []) rawPhotos.push({ ...ph, branch: photoBranch, people: (ph.people || []).map(canon) });
  if (F.rejected && F.rejected.length) rejected[photoBranch] = [...(rejected[photoBranch] || []), ...F.rejected];
  if (F.open_questions && F.open_questions.length && openQuestions[photoBranch]) openQuestions[photoBranch] = F.open_questions;
  if (F.summary && branchSummaries[photoBranch] != null) branchSummaries[photoBranch] += ' ' + F.summary;
  for (const fp of F.people || []) {
    if (!fp.id) continue; const id = canon(fp.id); let p = P.get(id);
    if (!p) { p = { id, name: fp.name || id, sex: 'U', aka: [], born: { date: '', place: '' }, died: { date: '', place: '' }, lived: '', buried: { place: '', url: '' }, parents: [], spouses: [], status: 'lead', evidence: '', summary: '', bioHtml: '', bio: '', timeline: [], wall: '', changes: '', src: [], baseYears: '', baseRel: '', baseBranch: '', owner: photoBranch.startsWith('_') ? null : photoBranch, isNew: true }; P.set(id, p); }
    if (fp.living === true) LIVING.add(id);
    if (LIVING.has(id)) { if (p.isNew || fp.living === true) { if (fp.name) p.name = fp.name; if (fp.sex && /^[MF]$/.test(fp.sex)) p.sex = fp.sex; if (Array.isArray(fp.parents) && fp.parents.length) p.parents = fp.parents.map(canon); if (Array.isArray(fp.spouses)) for (const x of fp.spouses) { const sid = canon(x.id); if (sid && !p.spouses.some(y => y.id === sid)) p.spouses.push({ id: sid, married: '' }); } p.status = 'confirmed'; p.src = [...new Set([...ms(fp.src), ...p.src])]; } continue; }
    if (fp.name && fp.name !== p.name) { p.aka = [...new Set([...(p.aka || []), p.name])]; p.name = fp.name; }
    if (fp.sex && /^[MF]$/.test(fp.sex)) p.sex = fp.sex;
    if (fp.aka) p.aka = [...new Set([...(p.aka || []), ...fp.aka])].filter(a => a !== p.name);
    if (fp.birth && (fp.birth.date || fp.birth.place)) p.born = { date: fp.birth.date || '', place: fp.birth.place || '' };
    if (fp.death && (fp.death.date || fp.death.place)) p.died = { date: fp.death.date || '', place: fp.death.place || '' };
    if (fp.burial && (fp.burial.place || fp.burial.url)) p.buried = { place: fp.burial.place || '', url: fp.burial.url || '' };
    if (Array.isArray(fp.parents)) p.parents = fp.parents.map(canon);
    if (Array.isArray(fp.spouses)) { const seen = new Map(p.spouses.map(x => [x.id, x])); for (const x of fp.spouses) { const sid = canon(x.id); if (sid) seen.set(sid, { id: sid, married: x.married || seen.get(sid)?.married || '' }); } p.spouses = [...seen.values()]; }
    if (fp.status) p.status = fp.status; if (fp.evidence) p.evidence = fp.evidence; if (fp.summary) p.summary = fp.summary;
    if (Array.isArray(fp.alt_parents)) p.altParents = fp.alt_parents;
    if (fp.bio && fp.bio.trim().length > 40) p.bio = fp.bio;
    if (fp.bio_append) p.bio = (p.bio ? p.bio + '\n\n' : '') + fp.bio_append;
    const note = fp.note || (fp.changes && !/^verified,? no change\.?$/i.test(fp.changes.trim()) ? fp.changes : '');
    if (note) p.changes = (p.changes && !/^verified,? no change\.?$/i.test(p.changes.trim()) ? p.changes + ' ' : '') + note;
    for (const t of fp.timeline || []) p.timeline.push({ date: String(t.date || ''), text: t.text || '', src: ms(t.src) });
    p.src = [...new Set([...ms(fp.src), ...p.src])];
  }
  return { F, ms, label, photoBranch }; /* for the parts of a supplement that are not people (service, places to see) */
}
for (const [branch] of BRANCHES) applySupplement(`research/${branch}/leads.json`, branch + ' (lead pass)', branch);
for (const [branch] of BRANCHES) applySupplement(`research/${branch}/kin.json`, branch + ' (kin pass)', branch);
/* later rounds: research/<branch>/pass4.json, pass5.json, … applied in order */
for (const [branch] of BRANCHES) { const dir = path.join(ROOT, 'research', branch);
  for (const f of fs.readdirSync(dir).filter(x => /^pass\d+(-[a-z]+)?\.json$/.test(x) && !(process.env.FH_SKIP_PASS || '').split(',').includes(String(parseInt(x.slice(4)))))   /* FH_SKIP_PASS=7 leaves a round out while it is still being written */.sort((a, b) => parseInt(a.slice(4)) - parseInt(b.slice(4)))) applySupplement(`research/${branch}/${f}`, `${branch} (round ${parseInt(f.slice(4))})`, branch); }
applySupplement('research/_family/findings.json', 'family papers', '_family');
/* small hand-checked additions (each file: same shape; people may carry "group" to say which family line they belong to) */
const supplements: (Applied & { file: string })[] = []; /* each supplement as read, with its source-key mapper */
/* files under research/_supplements that are not supplements of people: the journeys (built below into
   data/journeys.json) and the structured records the database importer reads (occupations, milestones, …) */
const NOT_PEOPLE = new Set(['journeys.json', 'structured.json']);
if (fs.existsSync(path.join(ROOT, 'research/_supplements'))) for (const f of fs.readdirSync(path.join(ROOT, 'research/_supplements')).filter(x => x.endsWith('.json') && !/\.pre-audit\.json$/.test(x) && !NOT_PEOPLE.has(x) && !(process.env.FH_SKIP || '').split(',').includes(x)).sort((m, n) => m.replace(/\.json$/, '').localeCompare(n.replace(/\.json$/, ''))))   /* 'deep-ancestry' before 'deep-ancestry-2' */ {
  const applied = applySupplement('research/_supplements/' + f, 'checked by hand', '_supplements');
  if (applied) supplements.push({ file: f, ...applied });
  /* (an entry without an id finds nobody: canon and the lookup take it as it is) */
  for (const fp of (rd('research/_supplements/' + f) as Findings).people || []) if (fp.group && P.has(canon(fp.id as string))) P.get(canon(fp.id as string))!.owner = fp.group;
}

stopAtFaults();
/* every research file is numbered: the ledger is written before anything that holds a number is */
ledger.save(false);

/* ---------- manual overrides ---------- */
for (const id of overrides.drop || []) P.delete(id);
/* corrections to the wording of sources carried over from the first tree: { "<source number>": {title?, says?, quote?} } */
for (const [n, patch] of Object.entries(overrides.sourcePatch || {})) { const s = sources[+n]; if (s) Object.assign(s, patch); else log(`override sourcePatch: no source ${n}`); }
for (const [id, patch] of Object.entries(overrides.patch || {})) { const p = P.get(id); if (p) Object.assign(p, patch); else log(`override patch: no person ${id}`); }
/* (the override gives the name and whatever else it sets: it is taken as fields of a person) */
for (const [id, p] of Object.entries(overrides.add || {})) if (!P.has(id)) P.set(id, { id, sex: 'U', aka: [], born: { date: '', place: '' }, died: { date: '', place: '' }, lived: '', buried: { place: '', url: '' }, parents: [], spouses: [], status: 'probable', evidence: '', summary: '', bioHtml: '', bio: '', timeline: [], wall: '', changes: '', src: [], baseYears: '', baseRel: '', baseBranch: '', owner: null, isNew: true, ...(p as Partial<WorkPerson>) } as WorkPerson);

/* what the overrides made of them (an alias, a patched status, someone added) */
for (const p of P.values()) { checkId('research/_overrides.json', 'a person', p.id); if (p.status) checkStatus('research/_overrides.json', 'a person', p.status); }
stopAtFaults();

/* ---------- graph clean-up ---------- */
for (const p of P.values()) {
  p.parents = [...new Set(p.parents.map(canon))].filter(x => { if (!P.has(x)) { log(`dangling parent ${x} on ${p.id}`); return false; } return x !== p.id; });
  p.spouses = p.spouses.map(s => ({ ...s, id: canon(s.id) })).filter(s => { if (!P.has(s.id)) { log(`dangling spouse ${s.id} on ${p.id}`); return false; } return s.id !== p.id; });
}
/* rejected people are detached from the pedigree but kept as documented dead ends */
for (const p of P.values()) p.parents = p.parents.filter(x => P.get(x)!.status !== 'rejected' || (log(`detached rejected parent ${x} from ${p.id}`), false));
/* a lead is never drawn as an ancestor: keep it beside the person as a possible parent instead */
for (const p of P.values()) { p.leadParents = p.parents.filter(x => P.get(x)!.status === 'lead'); p.parents = p.parents.filter(x => P.get(x)!.status !== 'lead'); }
/* alt_parents: a rival, unproven parentage kept beside the accepted one (shown as possible parents, never as proven) */
for (const p of P.values()) for (const x of (p.altParents || []).map(canon)) if (P.has(x) && P.get(x)!.status !== 'rejected' && !p.parents.includes(x) && !p.leadParents!.includes(x)) p.leadParents!.push(x);
/* spouses symmetric */
for (const p of P.values()) for (const s of p.spouses) { const q = P.get(s.id)!; if (!q.spouses.some(t => t.id === p.id)) q.spouses.push({ id: p.id, married: s.married }); else { const t = q.spouses.find(t => t.id === p.id)!; if (!t.married && s.married) t.married = s.married; } }
/* co-parents are shown as partners even when no marriage was recorded */
/* sex inference */
/* first names that settle a person's sex when the research did not say: a short common list, plus the family's own in the config */
const rx = (list: string[]): RegExp => new RegExp('^(' + list.join('|') + ')\\b', 'i');
const maleN = rx(['john', 'william', 'james', 'thomas', 'george', 'joseph', 'henry', 'charles', 'daniel', 'david', 'samuel', 'robert', 'peter', 'jacob', 'christian', 'stephen', 'nicholas', 'richard', 'edward', 'isaac', 'andrew', 'nathan', 'nathaniel', 'albert', 'fred', 'eugene', 'harry', 'aaron', 'joshua', 'mark', 'paul', 'michael', 'jack', 'tom', 'frank', 'howard', 'roger', 'allen', 'capt\\.', 'dr\\.', 'rev\\.', 'judge', ...CFG.names.male]);
const femN = rx(['mary', 'sarah', 'elizabeth', 'ann', 'anna', 'anne', 'martha', 'margaret', 'catherine', 'katherine', 'susan', 'susanna', 'susannah', 'nancy', 'hannah', 'lydia', 'jane', 'alice', 'eliza', 'emma', 'rebecca', 'rachel', 'abigail', 'deborah', 'barbara', 'emily', 'dorothy', 'virginia', 'patricia', 'carol', 'betty', 'annie', 'janet', 'clara', 'rose', 'judith', 'shirley', 'sara', 'maria', ...CFG.names.female]);
const kidsOf = new Map<string, string[]>();
for (const p of P.values()) for (const par of p.parents) { if (!kidsOf.has(par)) kidsOf.set(par, []); kidsOf.get(par)!.push(p.id); }
for (const p of P.values()) {
  if (p.sex !== 'U') continue;
  const first = p.name.replace(/^(Dr\.|Rev\.|Capt\.|Judge|Mrs\.|Mr\.)\s+/i, '');
  if (femN.test(first)) p.sex = 'F'; else if (maleN.test(first) || maleN.test(p.name)) p.sex = 'M';
}
for (const p of P.values()) { /* parent order: father first */
  if (p.parents.length === 2) { const [a, b] = p.parents.map(x => P.get(x)!); if (a.sex === 'F' && b.sex !== 'F') p.parents.reverse();
    const [f, m] = p.parents.map(x => P.get(x)!); if (f.sex === 'U' && m.sex === 'F') f.sex = 'M'; if (m.sex === 'U' && f.sex === 'M') m.sex = 'F'; }
}

/* ---------- relationship to the children at the root ---------- */
const ord = (n: number): string => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
type Step = [id: string, k: number];
function ancestorsOf(ids: string[]): Map<string, number> { const d = new Map<string, number>(); let fr = ids.map((i): Step => [i, 0]); while (fr.length) { const nx: Step[] = []; for (const [id, k] of fr) { if (d.has(id) && d.get(id)! <= k) continue; d.set(id, k); for (const par of (P.get(id) || { parents: [] as string[] }).parents) nx.push([par, k + 1]); } fr = nx; } return d; }
const up = ancestorsOf(ROOT_IDS.filter(i => P.has(i)));
const g = (sex: string, m: string, f: string, n: string): string => sex === 'M' ? m : sex === 'F' ? f : n;
function ancLabel(k: number, sex: string): string {
  if (k === 0) return '';
  if (k === 1) return g(sex, 'Father', 'Mother', 'Parent');
  if (k === 2) return g(sex, 'Grandfather', 'Grandmother', 'Grandparent');
  if (k === 3) return g(sex, 'Great-grandfather', 'Great-grandmother', 'Great-grandparent');
  return `${ord(k - 2)} great-${g(sex, 'grandfather', 'grandmother', 'grandparent')}`;
}
function relLabel(p: WorkPerson): string | null {
  if (ROOT_IDS.includes(p.id)) return '';
  if (up.has(p.id)) return ancLabel(up.get(p.id)!, p.sex);
  const mine = ancestorsOf([p.id]); let best: { a: number; b: number; aid: string } | null = null;
  for (const [aid, b] of mine) if (up.has(aid)) { const a = up.get(aid)!; if (!best || a + b < best.a + best.b) best = { a, b, aid }; }
  if (!best) return null;
  const { a, b } = best;
  if (b === 1) {
    if (a === 0) return null;
    if (a === 1) return g(p.sex, 'Brother', 'Sister', 'Sibling');
    if (a === 2) return g(p.sex, 'Uncle', 'Aunt', 'Uncle or aunt');
    if (a === 3) return g(p.sex, 'Great-uncle', 'Great-aunt', 'Great-uncle or aunt');
    return `${ord(a - 2)} great-${g(p.sex, 'uncle', 'aunt', 'uncle or aunt')}`;
  }
  const deg = Math.min(a, b) - 1, rem = Math.abs(a - b);
  const remS = rem === 0 ? '' : rem === 1 ? ' once removed' : rem === 2 ? ' twice removed' : ` ${rem} times removed`;
  return `${ord(deg)} cousin${remS}`;
}
for (const p of P.values()) { p.gen = up.has(p.id) ? up.get(p.id)! : null; p.rel = relLabel(p); }
{ /* possible ancestors: reachable from the children only by crossing at least one lead link */
  const d = new Map<string, number>(); let fr = ROOT_IDS.filter(i => P.has(i)).map((i): Step => [i, 0]);
  while (fr.length) { const nx: Step[] = []; for (const [id, k] of fr) { if (d.has(id) && d.get(id)! <= k) continue; d.set(id, k); const q = P.get(id)!; for (const par of [...q.parents, ...(q.leadParents || [])]) nx.push([par, k + 1]); } fr = nx; }
  for (const p of P.values()) if (!up.has(p.id) && d.has(p.id)) { const l = ancLabel(d.get(p.id)!, p.sex); p.rel = 'Possible ' + l.charAt(0).toLowerCase() + l.slice(1); p.possible = d.get(p.id); }
}
/* ---------- step relations: a parent's other husband or wife ----------
   kind "step"    = married the parent after this child was born (a step-parent);
        "earlier" = an earlier marriage of the parent;  "other" = order not known. */
const y4 = (v: unknown): number => { const m = String(v || '').match(yearRe); return m ? +m[1] : 0; };
const yrOf = (p: WorkPerson): number => y4(p.born && p.born.date);
function estBirth(p: WorkPerson): number {
  const y = yrOf(p); if (y) return y;
  for (const par of p.parents) { const ys = (kidsOf.get(par) || []).map(k => yrOf(P.get(k)!)).filter(Boolean); if (ys.length) return Math.round(ys.reduce((a, b) => a + b, 0) / ys.length); }
  for (const par of p.parents) { const py = yrOf(P.get(par)!); if (py) return py + 27; }
  return 0;
}
for (const p of P.values()) {
  const steps: PersonStep[] = [];
  for (const par of p.parents) for (const s of P.get(par)!.spouses) {
    if (p.parents.includes(s.id) || s.id === p.id || P.get(s.id)!.status === 'rejected') continue;
    const my = y4(s.married), by = estBirth(p); let kind: PersonStep['kind'] = 'other';
    if (my && by) kind = my >= by ? 'step' : 'earlier';
    else if (by) { const theirs = (kidsOf.get(s.id) || []).filter(k => P.get(k)!.parents.includes(par)).map(k => estBirth(P.get(k)!)).filter(Boolean);
      if (theirs.length) kind = Math.min(...theirs) > by ? 'step' : Math.max(...theirs) < by ? 'earlier' : 'other'; }
    steps.push({ id: s.id, via: par, kind });
  }
  if (steps.length) p.steps = steps;
}
for (const p of P.values()) {
  if (p.rel !== null || ROOT_IDS.includes(p.id)) continue;
  const viaSp = p.spouses.map(s => P.get(s.id)!).find(q => q.rel);
  if (viaSp) {
    p.rel = `${g(p.sex, 'Husband', 'Wife', 'Spouse')} of ${viaSp.name}`; p.relVia = viaSp.id;
    const k = up.get(viaSp.id);
    if (k !== undefined && k >= 1) { /* married an ancestor without being one: a step-ancestor, or an earlier marriage */
      const lineChild = (kidsOf.get(viaSp.id) || []).map(x => P.get(x)!).find(c => up.has(c.id));
      const st = lineChild && (lineChild.steps || []).find(x => x.id === p.id);
      if (st && st.kind === 'step') { p.rel = 'Step-' + ancLabel(k, p.sex).toLowerCase(); p.stepGen = k; }
      else if (st && st.kind === 'earlier') p.rel = `${g(p.sex, 'Earlier husband', 'Earlier wife', 'Earlier spouse')} of ${viaSp.name}`;
    }
    continue;
  }
  const kid = (kidsOf.get(p.id) || []).map(k => P.get(k)!).find(q => q.rel || q.spouses.some(s => P.get(s.id)!.rel));
  if (kid) { p.rel = `${g(p.sex, 'Father', 'Mother', 'Parent')} of ${kid.name}`; p.relVia = kid.id; continue; }
  p.rel = (p.baseRel || 'Connected family').replace(/\s*·.*$/, ''); p.relFallback = true;
}
/* children of a step-ancestor who share no parent with the line: step-brothers, step-aunts, step-great-uncles … */
for (const p of P.values()) {
  if (!p.relFallback) continue;
  const sp = p.parents.map(x => P.get(x)).find((q): q is WorkPerson & { stepGen: number } => !!(q && q.stepGen));
  if (!sp) continue;
  const a = sp.stepGen, base = a === 1 ? g(p.sex, 'brother', 'sister', 'sibling') : (a === 2 ? '' : a === 3 ? 'great-' : `${ord(a - 2)} great-`) + g(p.sex, 'uncle', 'aunt', 'uncle or aunt');
  p.rel = 'Step-' + base; p.relVia = sp.id;
}

/* ---------- side (paternal / maternal): through the father or the mother of the people at the root ---------- */
const FATHER = CFG.rootParents.father, MOTHER = CFG.rootParents.mother;
function sideOf(p: WorkPerson, seen = new Set<string>()): string | null {
  if (ROOT_IDS.includes(p.id)) return 'r';
  if (seen.has(p.id)) return null; seen.add(p.id);
  const mine = ancestorsOf([p.id]);
  const viaF = mine.has(FATHER) || [...mine.keys()].some(a => a !== MOTHER && ancF.has(a));
  const viaM = mine.has(MOTHER) || [...mine.keys()].some(a => a !== FATHER && ancM.has(a));
  if (viaF && !viaM) return 'p'; if (viaM && !viaF) return 'm'; if (viaF && viaM) return 'r';
  return null;
}
const ancF = ancestorsOf(P.has(FATHER) ? [FATHER] : []), ancM = ancestorsOf(P.has(MOTHER) ? [MOTHER] : []);
const branchSide: Record<string, Side> = Object.fromEntries(BRANCHES.map(b => [b[0], b[2]]));
const baseSide = CFG.firstTree.side; /* the first tree's own branch keys, for people no research branch has claimed */
for (const p of P.values()) p.side = sideOf(p);
for (let pass = 0; pass < 12; pass++) for (const p of P.values()) if (p.side) for (const x of p.leadParents || []) { const q = P.get(x)!; if (!q.side) q.side = p.side; for (const y of q.parents) if (!P.get(y)!.side) P.get(y)!.side = q.side; }
for (let pass = 0; pass < 12; pass++) for (const p of P.values()) if (p.side && p.possible) for (const y of p.parents) if (!P.get(y)!.side) P.get(y)!.side = p.side;
for (const p of P.values()) if (!p.side) {
  const sp = p.spouses.map(s => P.get(s.id)!).find(q => q.side); const kid = (kidsOf.get(p.id) || []).map(k => P.get(k)!).find(q => q.side);
  p.side = (sp && sp.side) || (kid && kid.side) || lookup(branchSide, p.owner) || lookup(baseSide, p.baseBranch) || 'p';
}
/* lineage group: research branch, else nearest relative's */
const baseToBranch = CFG.firstTree.branch;
for (const p of P.values()) p.group = p.owner || lookup(baseToBranch, p.baseBranch) || (ROOT_IDS.includes(p.id) ? 'root' : CFG.defaultBranch);
for (const [id, branch] of Object.entries(CFG.branchOf)) if (P.has(id)) P.get(id)!.group = branch;

/* ---------- presentation fields ---------- */
const esc = (s: unknown): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function safeInline(html: unknown): string { /* keep only <b>/<i>/<em>; everything else is text */
  return esc(String(html).replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;|&rsquo;/g, '’').replace(/&quot;/g, '"'))
    .replace(/&lt;(\/?)(b|i|em|strong)&gt;/g, '<$1$2>').replace(/&lt;br\s*\/?&gt;/g, ' ').replace(/&lt;\/?(span|a|p|div|u|small|sup)[^&]*&gt;/g, '');
}
const yr = (s: unknown): string => { const m = String(s || '').match(yearRe); return m ? m[1] : ''; };
function lifespan(p: WorkPerson): string {
  if (MINORS.has(p.id)) return p.baseYears || '';
  if (LIVING.has(p.id)) { const by = yr(p.born.date); return by ? `b. ${by}` : ''; }
  const b = yr(p.born.date), d = yr(p.died.date);
  /* keep the qualifier a date was recorded with: "bef. 1765", "aft. 1805", "c. 1435", "bp. 1566" */
  const ca = (s: unknown): string => { const t = String(s).trim(); return /^(bef|before|by)\b/i.test(t) ? 'bef. ' : /^(aft|after)\b/i.test(t) ? 'aft. ' : /^(c\.|ca|abt|about|say)/i.test(t) ? 'c. ' : /^bp\./i.test(t) ? 'bp. ' : ''; };
  if (b && d) return `${ca(p.born.date)}${b} – ${ca(p.died.date)}${d}`;
  if (b) return `b. ${ca(p.born.date)}${b}`; if (d) return `d. ${ca(p.died.date)}${d}`;
  const m = (p.baseYears || '').split('·')[0].trim(); return yearRe.test(m) ? m : '';
}
function shortPlace(s: unknown): string { return placeWritten(String(s || '').replace(/\s*\((assumed|probable|compiled|cousin tree|family home)[^)]*\)/gi, '').trim()); }
const out: PersonRecord[] = [];
for (const p of P.values()) {
  const living = LIVING.has(p.id), minor = MINORS.has(p.id);
  const paras = p.bio ? p.bio.split(/\n\s*\n/).map(s => safeInline(s.trim())).filter(Boolean)
    : p.bioHtml ? [safeInline(p.bioHtml)] : [];
  const tl = p.timeline.filter(t => t.text).map((t): PersonTimelineItem => ({ d: t.date, t: t.text, s: t.src || [] }));
  tl.sort((a, b) => (+yr(a.d) || 9999) - (+yr(b.d) || 9999));
  const rec: PersonRecord = {
    /* (side, group and gen were set for everyone by the passes above) */
    id: p.id, name: p.name, sex: p.sex, side: p.side!, group: p.group!, status: p.placeholder ? 'unknown' : p.status,
    years: lifespan(p), rel: p.rel || '', gen: p.gen!,
    parents: p.parents, steps: p.steps && p.steps.length ? p.steps : undefined, stepGen: p.stepGen || undefined, leadParents: p.leadParents && p.leadParents.length ? p.leadParents : undefined, possible: p.possible || undefined, spouses: p.spouses.map(s => s.married ? { id: s.id, m: s.married } : { id: s.id }),
    src: p.src.filter(n => sources[n]),
  };
  if (p.aka && p.aka.length) rec.aka = p.aka.filter(a => a && a !== p.name);
  /* the surname connects people; the build records no birth surnames, so both say the same until the pass below */
  const { surname } = parseName(p.name); if (surname) { rec.surname = surname; rec.surnameAtBirth = surname; }
  if (living) rec.living = 1; if (minor) rec.minor = 1; if (p.isNew) rec.isNew = 1;
  /* Family decisions (24 Dec 2026): living relatives, children included, are shown in full like
     everyone else, within the research bounds. The living/minor flags are kept only as labels. */
  if (p.born.date || p.born.place) rec.born = { d: p.born.date, p: shortPlace(p.born.place) };
  if (!living && (p.died.date || p.died.place)) rec.died = { d: p.died.date, p: shortPlace(p.died.place) };
  if (!living && (p.buried.place || p.buried.url)) rec.buried = { p: placeWritten(p.buried.place), u: p.buried.url };
  if (p.lived) rec.lived = shortPlace(p.lived);
  if (p.evidence) rec.evidence = p.evidence; if (p.summary) rec.summary = p.summary;
  if (tl.length) rec.timeline = tl;
  if (p.wall) rec.wall = safeInline(p.wall);
  if (p.changes && !/^verified,? no change\.?$/i.test(p.changes.trim())) rec.changes = p.changes;
  if (paras.length) rec.bio = paras;
  const narrative = composeNarrative(rec.summary, rec.bio);
  if (narrative) rec.narrative = narrative;
  if (p.relVia) rec.relVia = p.relVia;
  out.push(rec);
}
{ /* a maiden name inside the name, where a parent has that surname (as the API derives it; `parents` holds no leads) */
  const byId = new Map(out.map(r => [r.id, r]));
  for (const r of out) {
    const found = birthSurnameFromParents(r.name, r, r.parents.flatMap(id => byId.get(id) ?? []));
    if (found && !sameName(found, r.surname)) { r.birthSurname = found; r.birthSurnameDerived = true; r.surnameAtBirth = found; }
  } }

/* ---------- media ---------- */
let media: MediaItem[] = [];
if (exists('photos/manifest.json')) {
  const listed = rd('photos/manifest.json') as MediaItem[];
  listed.forEach((m, i) => {
    checkPictureFile(`the file of picture ${i + 1}`, m.file);
    if (m.avatar !== undefined && m.avatar !== null && m.avatar !== '') checkPictureFile(`the portrait of picture ${i + 1}`, m.avatar);
  });
  media = listed.filter(m => (m.people || []).every(id => P.has(canon(id)) || (log(`media ${m.id}: unknown person ${id}`), true)));
  /* tools/photos.ts gives every picture its own id; a manifest made otherwise (or before that) may not: the later
     of two gets `<id>--2` here, as the import would store it (tools/lib/media-ids.ts) */
  media.forEach((m, i) => { checkPictureId('photos/manifest.json', `picture ${i + 1}`, m.id); });
  stopAtFaults();
  const unique = uniqueMediaIds();
  for (const m of media) { const id = unique(m.id); if (id !== m.id) { log(`media ${m.id}: listed more than once; this one is ${id}`); m.id = id; } }
  const byP: Record<string, string[]> = {};
  for (const m of media) { m.people = (m.people || []).map(canon).filter(id => P.has(id)); for (const id of m.people) (byP[id] = byP[id] || []).push(m.id); }
  for (const r of out) { if (byP[r.id]) r.media = byP[r.id]; const av = media.find(m => m.avatarFor === r.id); if (av) r.photo = av.avatar; }
}
fs.writeFileSync(path.join(ROOT, 'research/_raw-photos.json'), JSON.stringify(rawPhotos, null, 1));
/* a workspace may carry its images ready-made (photos/p/*.jpg beside photos/manifest.json) instead of running
   tools/photos.ts: they are copied into site/p as they are (not a link, which could name any file of this computer:
   one is refused above, with every other file there that cannot be used) */
stopAtFaults();
if (fs.existsSync(readyDir)) { fs.mkdirSync(path.join(ROOT, 'site/p'), { recursive: true });
  for (const f of ready) fs.copyFileSync(path.join(readyDir, f), path.join(ROOT, 'site/p', f)); }
/* a picture named but nowhere to be found shows as a gap: said aloud (tools/photos.ts, which writes its own
   manifest and images after a first build, is not waited for) */
if (!fs.existsSync(path.join(ROOT, 'photos/original'))) {
  const gone = [...new Set(media.flatMap(m => [m.file, m.avatar]).filter((f): f is string => Boolean(f)))].filter(f => !fs.existsSync(path.join(ROOT, 'site', f)));
  for (const f of gone) console.warn(`photos/manifest.json: ${f} is not in photos/p: that picture will not show`);
}

/* ---------- stories ---------- */
let stories: Story[] = [];
const storyMoved = new Map<string, string>(); /* an address a chapter had before ("was") -> its slug now */
const storySrc: number[] = []; /* source numbers the chapters cite: kept in sources.json like any cited source */
if (fs.existsSync(path.join(ROOT, 'stories'))) {
  const files = fs.readdirSync(path.join(ROOT, 'stories')).filter(f => f.endsWith('.json')).sort().map(f => ({ f, st: rd('stories/' + f) as Story }));
  files.sort((a, b) => (a.st.order || 99) - (b.st.order || 99));
  for (const { f, st } of files) checkId('stories/' + f, 'the chapter (its slug)', st.slug);
  stopAtFaults();
  stories = files.map(x => x.st);
  /* what a chapter cites by the research's own keys becomes the record's numbers (tools/cite.ts) */
  for (const { f, st } of files) storySrc.push(...citeStory(st, f, { files: sourceFiles, has: n => !!sources[n], log }));
  /* chapters may link a person by an id that was later merged into another: follow the alias */
  for (const st of stories) { st.people = (st.people || []).map(canon);
    for (const b of st.body || []) { if (b.html) b.html = b.html.replace(/\[\[([a-z0-9-]+)\|/g, (_m: string, id: string) => '[[' + canon(id) + '|'); if (b.ids) b.ids = b.ids.map(canon); } }
  /* where a chapter used to be: only addresses no chapter has now, each of one chapter */
  const slugs = new Set(stories.map(s => s.slug));
  for (const { f, st } of files) {
    if (st.was === undefined) continue;
    const was: string[] = [];
    if (!Array.isArray(st.was)) log(`stories/${f}: "was" left out: it must be a list of slugs, as in "was": ["old-slug"]`);
    else for (const w of st.was as unknown[]) {
      const why = typeof w !== 'string' || !/^[a-z0-9][a-z0-9-]{1,59}$/.test(w) ? 'it is not a slug' : slugs.has(w) ? (w === st.slug ? 'it is the slug the chapter has' : 'another chapter has this slug') : storyMoved.has(w) && storyMoved.get(w) !== st.slug ? `the chapter ${storyMoved.get(w)} names it too` : '';
      if (why || typeof w !== 'string') log(`stories/${f}: "was" ${JSON.stringify(w)} left out: ${why}`);
      else if (st.slug && !was.includes(w)) { was.push(w); storyMoved.set(w, st.slug); }
    }
    if (was.length) st.was = was; else delete st.was;
  }
}

/* ---------- checks ---------- */
const byId: Record<string, PersonRecord> = Object.fromEntries(out.map(r => [r.id, r]));
for (const r of out) {
  const by = +yr(r.born && r.born.d);
  for (const pid of r.parents) { const q = byId[pid]; const qb = +yr(q.born && q.born.d), qd = +yr(q.died && q.died.d);
    if (by && qb && (by - qb < 13 || by - qb > 75)) log(`AGE CHECK: ${r.id} b.${by} vs parent ${pid} b.${qb}`);
    if (by && qd && by - qd > 1) log(`AGE CHECK: ${r.id} b.${by} after parent ${pid} d.${qd}`); }
  if (r.parents.length > 2) log(`>2 parents: ${r.id} ${r.parents}`);
}
(function cycles() { const st: Record<string, number> = {}; const visit = (id: string): void => { if (st[id] === 2) return; if (st[id] === 1) { log('CYCLE at ' + id); return; } st[id] = 1; byId[id].parents.forEach(visit); st[id] = 2; }; out.forEach(r => visit(r.id)); })();
const newBy: Record<string, string[]> = {}; out.filter(r => r.isNew).forEach(r => { const k = r.name.toLowerCase().replace(/[^a-z ]/g, '').split(' ').filter(w => w.length > 2).sort().join(' '); (newBy[k] = newBy[k] || []).push(r.id + '@' + r.group); });
for (const [k, v] of Object.entries(newBy)) if (v.length > 1) log(`POSSIBLE DUPLICATE: ${k}: ${v.join(', ')}`);

/* ---------- service by war and places to see (tools/service.ts; docs/spec.md "Service, places to see and saved copies") ----------
   Both come from the one supplement that carries them. A service entry's sources are added to the profile it is
   shown on, translated to source numbers by that supplement's own key mapper, so they are numbered and listed
   like every other source. */
PL.configure(CFG.places); /* the family's own additions to the gazetteer */
let actionSrc: number[] = []; /* source numbers the help-wanted actions cite: kept in sources.json like any cited source */
{ const sup = supplements.filter(x => Array.isArray(x.F.service) || Array.isArray(x.F.places_to_see));
  if (sup.length > 1) log(`service: ${sup.map(x => x.file).join(', ')} all carry service or places_to_see; only ${sup[0].file} is used`);
  const one: Pick<Applied, 'F' | 'ms' | 'photoBranch'> = sup[0] || { F: {}, ms: () => [], photoBranch: '_supplements' };
  const service = SV.buildService(one.F, { people: byId, mapSrc: one.ms, canon, log });
  for (const [id, ns] of Object.entries(service.cited)) byId[id].src = [...new Set([...byId[id].src, ...ns])];
  const visit = SV.buildVisit(one.F, { people: byId, media, places: PL, photos: supplements.flatMap(x => x.F.photos || []), photoBranch: one.photoBranch, home: CFG.home.states, canon, log });
  fs.mkdirSync(path.join(ROOT, 'site/data'), { recursive: true });
  const rows = (arr: unknown[]): string => '[\n  ' + arr.map(x => JSON.stringify(x)).join(',\n  ') + '\n ]';
  fs.writeFileSync(path.join(ROOT, 'site/data/service.json'), `{\n "wars": ${rows(service.data.wars)},\n "entries": ${rows(service.data.entries)},\n "likeness": ${rows(service.data.likeness)},\n "people": ${service.data.people},\n "checked": ${service.data.checked},\n "open": ${JSON.stringify(service.data.open)}\n}\n`);
  fs.writeFileSync(path.join(ROOT, 'site/data/visit.json'), `{\n "regions": ${rows(visit.regions)},\n "entries": ${rows(visit.entries)},\n "graves": ${rows(visit.graves)},\n "unplaced": ${visit.unplaced}\n}\n`);
  console.log(`service ${service.data.entries.length} entries for ${service.data.people} people in ${service.data.wars.length} wars · places to see ${visit.entries.length} (${visit.entries.filter(e => e.near_home).length} near home, ${visit.entries.filter(e => e.media).length} with a picture) · burial grounds ${visit.graves.length}`); }

/* ---------- "Help wanted": the next steps that need a person (tools/actions.ts; docs/spec.md "Help wanted") ----------
   research/_actions.json is written by research and may not exist yet: the list is then empty. FH_ACTIONS names
   another file to read instead (a fixture, for working on the site before the real list exists). */
{ const file = process.env.FH_ACTIONS ? path.resolve(process.env.FH_ACTIONS) : path.join(ROOT, 'research/_actions.json');
  let F: ActionsFile | null = null;
  if (fs.existsSync(file)) { try { F = JSON.parse(fs.readFileSync(file, 'utf8')) as ActionsFile | null; } catch (e) { log(`actions: INVALID JSON in ${path.relative(ROOT, file)}: ${why(e)}`); } }
  const actions = AC.buildActions(F, { people: byId, branches: BRANCHES.map(b => b[0]), hasSource: n => !!sources[n], canon, log });
  actionSrc = actions.actions.flatMap(a => a.src);
  const rows = (arr: unknown[]): string => '[\n  ' + arr.map(x => JSON.stringify(x)).join(',\n  ') + '\n ]';
  fs.mkdirSync(path.join(ROOT, 'site/data'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'site/data/actions.json'), `{\n "v": 1,\n "updated": ${JSON.stringify(actions.updated)},\n "resources": ${rows(actions.resources)},\n "actions": ${rows(actions.actions)}\n}\n`);
  console.log(`help wanted ${actions.actions.length} actions · ${actions.resources.length} resources${F ? '' : ' (no research/_actions.json yet)'}${process.env.FH_ACTIONS ? ' — from FH_ACTIONS, not the research file' : ''}`); }

/* ---------- "Where the trail stops": a file for every end of line (tools/walls.ts; docs/spec.md "Where the trail stops") ----------
   research/_walls/<list>.json are written by research while builds run: a list that is absent, empty or
   half-written is skipped (with a line in the report) and picked up by the next build. FH_WALLS names another
   folder to read instead (a fixture). */
let wallCounts = { total: 0, open: 0 };
{ const PLW = PL;
  const dir = process.env.FH_WALLS ? path.resolve(process.env.FH_WALLS) : path.join(ROOT, 'research/_walls');
  const lists = WL.readLists(dir, log);
  const kids: Record<string, string[]> = {}; for (const r of out) for (const par of [...r.parents, ...(r.leadParents || [])]) (kids[par] = kids[par] || []).push(r.id);
  const placeOf = (text: string): { label: string } | null => { const x = text ? PLW.resolvePlace(text, null) : null; if (!x || !x.cc) return null;
    const region = x.cc === 'US' ? (x.rg ? SV.stateLabel(x.rg, PLW.REGION_NAME.US || {}) : '') : ((PLW.REGION_NAME[x.cc] || {})[x.rg] || '');
    const country = x.cc === 'US' ? (region ? '' : 'United States') : (PLW.COUNTRY_NAME[x.cc] || x.cc);
    return { label: [region, country].filter(Boolean).join(', ') }; };
  const walls = WL.buildWalls(lists, { people: byId, kids, placeOf, branches: BRANCHES.map(b => b[0]), today: new Date().toISOString().slice(0, 10), canon, log });
  wallCounts = { total: walls.counts.total, open: walls.counts.open };
  const rows = (arr: unknown[]): string => '[\n  ' + arr.map(x => JSON.stringify(x)).join(',\n  ') + '\n ]';
  fs.mkdirSync(path.join(ROOT, 'site/data'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'site/data/walls.json'), `{\n "v": 1,\n "built": ${JSON.stringify(walls.built)},\n "lists": ${JSON.stringify(walls.lists)},\n "counts": ${JSON.stringify(walls.counts)},\n "walls": ${rows(walls.walls)}\n}\n`);
  console.log(`walls ${walls.counts.total} ends of line in ${lists.length} list${lists.length === 1 ? '' : 's'} · ${walls.counts.open} open · ${walls.counts.stale} not checked for six months${process.env.FH_WALLS ? ' — from FH_WALLS, not research/_walls' : ''}`); }

/* ---------- birthplaces: normalised by place and date (tools/places.ts; docs/spec.md "Birthplaces and the map") ---------- */
{ const miss: Record<string, number> = {}; let n = 0, ok = 0;
  for (const r of out) { if (!r.born || !r.born.p) continue; n++;
    const raw = P.get(r.id)?.born?.place || r.born.p;   /* unshortened text keeps "(assumed)" for hedging */
    const x = PL.resolvePlace(raw, PL.estimateYear(r)); if (x) { Object.assign(r.born, x); ok++; } else miss[raw] = (miss[raw] || 0) + 1; }
  fs.mkdirSync(path.join(ROOT, 'site/data'), { recursive: true });
  /* births: the nameless birth events the Places globe scrubs through (kept on one line: it is a table, not prose) */
  fs.writeFileSync(path.join(ROOT, 'site/data/places.json'), JSON.stringify({ ...PL.summarise(out), all: PL.summarise(out, { scope: 'all' }) }, null, 1)
    .replace(/\n}$/, ',\n "births": ' + JSON.stringify(PL.births(out)) + '\n}'));
  fs.writeFileSync(path.join(ROOT, 'research/_places-report.txt'), `birthplaces resolved: ${ok} of ${n}\nunresolved place strings (count, text):\n`
    + Object.entries(miss).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s, c]) => `${c}\t${s}`).join('\n') + '\n'); }

/* ---------- write ---------- */
const linkStatus: LinkCheck = exists('research/_linkcheck.json') ? rd('research/_linkcheck.json') as LinkCheck : {};
for (const s of sources) if (s && s.url && [404, 410].includes(linkStatus[s.url])) s.dead = 1;
const arch: ArchiveIndex = exists('archive/index.json') ? rd('archive/index.json') as ArchiveIndex : {};
/* page text the auditors saved by hand for sites that refuse automated download (line 2 of each file is the URL) */
for (const [branch] of BRANCHES) { const dir = path.join(ROOT, 'research', branch, 'cache'); if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) { if (!f.endsWith('.txt')) continue; const u = (fs.readFileSync(path.join(dir, f), 'utf8').split('\n')[1] || '').trim(); if (/^https?:/.test(u)) arch[u] = { ...(arch[u] || {}), browser_file: `research/${branch}/cache/${f}` }; } }
for (const s of sources) if (s && s.url && arch[s.url]) { const a = arch[s.url]; if ((a.file && !a.blocked) || a.browser_file || a.wayback_file) s.kept = 1; if (a.wayback) s.wb = a.wayback; }
/* which saved copies exist, by source number: for the API only (GET /api/sources/{n}/copy). It is written outside
   site/ on purpose: the static site is published without the archive and must not refer to its files. */
const copies: Record<number, SavedCopy> = {};
for (const s of sources) if (s && s.url && arch[s.url]) { const c = SV.copyOf(arch[s.url]); if (c) copies[s.n] = c; }
const usedSrc = new Set([...out.flatMap(r => [...r.src, ...(r.timeline || []).flatMap(t => t.s)]), ...actionSrc, ...storySrc]);
const srcOut = sources.filter((s): s is SourceRecord => !!(s && usedSrc.has(s.n)));
const maxGen = Math.max(...out.map(r => r.gen || 0));
const ancestors = out.filter(r => r.gen != null && r.gen > 0);
/* headline figures count only what is evidenced: leads, and people reached only through a lead, are left out */
const proven = out.filter(r => !r.possible && r.status !== 'lead' && r.status !== 'rejected');
const earliest = Math.min(...proven.map(r => +yr((r.born && r.born.d) || (r.died && r.died.d)) || 9999));
const earliestLead = Math.min(...out.filter(r => r.status !== 'rejected').map(r => +yr((r.born && r.born.d) || (r.died && r.died.d)) || 9999));
const meta: Meta = {
  title: CFG.title, rootNames: CFG.rootNames,
  built: new Date().toISOString().slice(0, 10), people: out.length, ancestors: ancestors.length, generations: maxGen + 1,
  walls: wallCounts, /* ends of line with a file under research/_walls, and how many of them are still open */
  earliestYear: earliest, earliestLeadYear: earliestLead, sources: srcOut.length, kept: srcOut.filter(s => s.kept).length, media: media.length, added: out.filter(r => r.isNew).length,
  branches: BRANCHES.map(([id, label, side]) => ({ id, label, side, summary: branchSummaries[id] || '', open: openQuestions[id] || [], rejected: rejected[id] || [], count: out.filter(r => r.group === id).length })),
};
/* the short name of the site (family config "shortName"): written only when the config gives one */
if (CFG.shortName) meta.shortName = CFG.shortName;
const dir = path.join(ROOT, 'site/data'); fs.mkdirSync(dir, { recursive: true });
const lines = (arr: unknown[]): string => '[\n' + arr.map(x => JSON.stringify(x)).join(',\n') + '\n]\n';
fs.writeFileSync(path.join(dir, 'people.json'), lines(out));
fs.writeFileSync(path.join(dir, 'sources.json'), lines(srcOut));
fs.writeFileSync(path.join(dir, 'media.json'), lines(media));
fs.writeFileSync(path.join(dir, 'stories.json'), lines(stories));
fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 1));
/* The "Places and times" page and the journeys. These files are always written, so the read-only site never
   asks for one that is not there:
   - history.json: the shared timeline of general history, from the repository's reference data
     (db/seed/historical-events.json), in the shape GET /api/times gives an event:
     {events:[{id, title, kind, from, to, country, region, summary, url, importance, …}]};
   - conflicts.json: the wars with their sides, battles and sites (db/seed/conflicts.json), as it is;
   - homes.json: {homes:{<person id>:[{year, endYear, place, cc, rg, lat, lon, basis}]}}, what
     GET /api/places/homes answers: every dated place of living, by year. basis "home": a part of a person's
     `lived` text ("A → B; C") whose first note in round brackets holds a year. basis "census": a census
     milestone of the research's structured file (research/_supplements/structured.json; docs/spec.md "The
     research's files") for a person of the tree, not graded rejected, with a place and a year (read from its
     date, else the year the entry gives). People without one are left out;
   - journeys.json: the research's journeys file (research/_supplements/journeys.json, else research/_journeys.json;
     docs/spec.md "The research's journeys file"), read the way the database import reads it and written in the
     shape the API holds a journey in, so the read-only site and GET /api/journeys give a page the same thing:
     {journeys:[{id, title, kind, from, to, depart:{date, year}, arrive:{date, year}, means, vessel, route, summary,
     grade, evidence, event, stops:[{place, date, year, note}], people:[{id, role, age, note, grade}], src, media,
     places_to_visit, stories, origin}], sources:[…]}. A place is {name, cc, rg, lat?, lon?}; an end nobody could
     name is null. `src` holds source numbers only; `sources` are the sources the journeys file gives that the
     built record does not have, numbered from 100,001 up as the import numbers them (sources.json is not touched). */
{
  type Row = Record<string, unknown>;
  const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
  const listIn = (file: string, key: string, what: string): Row[] => {
    if (!fs.existsSync(file)) return [];
    try {
      const j: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      const list: unknown = Array.isArray(j) ? j : isRow(j) ? j[key] : null;
      if (Array.isArray(list)) return list.filter(isRow);
      log(`${what}: ${path.basename(file)} has no "${key}" list; ignored`);
    } catch { log(`${what}: ${path.basename(file)} is not valid JSON; ignored`); }
    return [];
  };
  const seed = path.join(WS.repo, 'db', 'seed');
  const events = listIn(path.join(seed, 'historical-events.json'), 'events', 'history').map((e) => {
    const { from_year, to_year, source_url, ...rest } = e;
    return { ...rest, from: from_year ?? rest.from ?? null, to: to_year ?? rest.to ?? null, url: source_url ?? rest.url ?? '' };
  });
  fs.writeFileSync(path.join(dir, 'history.json'), JSON.stringify({ events }, null, 1));
  const conflictSeed = listIn(path.join(seed, 'conflicts.json'), 'conflicts', 'conflicts');
  fs.writeFileSync(path.join(dir, 'conflicts.json'), JSON.stringify({ conflicts: conflictSeed }, null, 1));

  /* ---- the homes and the journeys: what the database holds after the import ----
     The API answers from the database, filled by the import of this very build (services/api/src/db/importer.ts,
     after the seeds of db/seed). What follows goes through that import in its own order, as it runs on a newly
     seeded database, and keeps what it would keep: the same words understood, the same limits, the same things
     left out. A journey the import would refuse is left out whole; whatever a journey points at that this build
     does not have (a person, a picture, a place to visit, a chapter, a source number) is left out of it.

     Homes and journeys name places, and the database has ONE row for a place: its id is made from the name
     without case, accents and punctuation, and the row is written by whatever names the place first. So the
     name shown, the modern country and region and the coordinates of a home or of a journey's end come from
     the first of these to name it: a battle of the seed; a person's birth, death, burial or home; a place to
     visit; a map in a chapter; a journey; a record of the structured file. The table of places is therefore
     rebuilt here in that order, and the homes and journeys are read off it at the end, the way
     db/tree-store.ts reads them for GET /api/places/homes and the journeys routes.
     Sources: db/records.ts (the readers), db/people-writer.ts, db/journey-writer.ts, core/journeys.ts
     (`validateJourney`, lenient), db/facts.ts (`readFact`, lenient, and `planFact`), db/structured.ts, db/seed.ts. */
  class Refused extends Error {}
  const bad = (message: string): never => { throw new Refused(message); };
  /** what a reader gives, or null when it refuses the entry */
  const taken = <T>(read: () => T): T | null => { try { return read(); } catch (e) { if (e instanceof Refused) return null; throw e; } };

  /* Reading a year out of a date as written. One rule, kept in three places that must agree: here,
     services/api/src/db/records.ts `yearIn` (the import and the API) and web/src/year.ts `yearIn` (the pages).
     The first run of three or four digits standing alone, from 100 to 2029. A year whose last digit is
     unknown ("162?": some year of the 1620s) is not the year 162: it is left out, and the next year written is
     read instead ("162? (baptised 1624)" is 1624). "912?" stays 912 with a doubt: no decade 9120 exists. */
  const yearIn = (s: unknown): number | null => {
    if (typeof s !== 'string') return null;
    const m = /(?<!\d)(\d{3,4})(?!\d)/.exec(s.replace(/(?<!\d)(?:1\d\d|20[0-2])\?/g, ' '));
    const y = m ? Number(m[1]) : 0;
    return y >= 100 && y <= 2029 ? y : null;
  };
  /* the place a text names, without bracketed notes and trailing remarks (db/records.ts `placeName`), tidied: no
     space left before a comma, initials at the end with their full stop ("Washington, D.C.") and the state of
     Washington as the site writes it (`tidyPlaceName`) */
  const tidyPlaceName = (name: string): string => { const t = placeWritten(name.replace(/\s+([,;])/g, '$1')); return /(?:^|[\s,])(?:\p{L}\.)+\p{L}$/u.test(t) ? `${t}.` : t; };
  const placeName = (text: unknown, cc?: string | null, rg?: string | null): string => (typeof text !== 'string' ? '' : placeWritten(tidyPlaceName(text.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').split(/\s[—–]\s/)[0].replace(/\s+/g, ' ').replace(/^[\s,;.?]+|[\s,;.?]+$/g, '').trim()), cc, rg));
  /* one spelling for each place: what the id of its row is made from (db/records.ts `normalisePlace`); '' is no place */
  const SPECIAL: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i' };
  const placeKey = (name: string): string => placeWritten(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[ßæœøđðþłı]/g, (c) => SPECIAL[c] ?? c).replace(/\s+/g, ' ').trim()
    .replace(/['’‘`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  /* the homes a "lived" summary lists: "A → B; C" is three places, in that order (db/records.ts `livedPlaces`) */
  const livedPlaces = (lived: unknown): string[] => (typeof lived !== 'string' ? [] : lived.split(/\s*(?:→|;)\s*/).map((s) => s.trim()).filter((s) => placeName(s) !== ''));

  /* The modern country and region of a place text, as the import works them out: with the research tools'
     resolver (tools/places.ts `resolvePlace`) as the import script and the local server load it, which is the
     gazetteer of that file WITHOUT the family config's own towns. (Birthplaces are not resolved by the import:
     it takes the country and region this build has already written into people.json.) */
  const gazetteer = PL.createGazetteer();
  const resolved = new Map<string, { cc: string; rg: string } | null>();
  const resolvePlace = (text: string, year: number | null): { cc: string; rg: string } | null => {
    const key = `${year ?? ''}|${text}`;
    let found = resolved.get(key);
    if (found === undefined) {
      found = null;
      try { const r = gazetteer.resolvePlace(text, year ?? undefined); if (r && typeof r.cc === 'string' && r.cc) found = { cc: r.cc, rg: typeof r.rg === 'string' ? r.rg : '' }; } catch { /* a place the gazetteer cannot read has no country */ }
      resolved.set(key, found);
    }
    return found;
  };

  /* the table of places: one row for each spelling */
  type PlaceRow = { name: string; cc: string | null; rg: string | null; lat: number | null; lon: number | null };
  const placeRows = new Map<string, PlaceRow>();
  /* rows the import itself makes: it never looks at one of them again in the same run, whoever names the place next */
  const planned = new Set<string>();

  /* ---- a record of the structured kind (db/facts.ts `readFact`, the lenient reading) ----
     Only what can refuse a record, and what a place or a home is made from, is read. Listed for each kind:
     the columns in the order the import reads them (f: the name in the file; c: the column, also understood as
     a name; also: other names). Categories other than a milestone's never refuse a record and are not listed. */
  type Col = { f: string; c?: string; also?: string[] } & (
    | { t: 'text'; max: number; req?: boolean; long?: boolean }
    | { t: 'enum'; values: string[]; def: string }
    | { t: 'date'; year: string }
    | { t: 'int' | 'json' | 'source' | 'place' | 'org' }
    | { t: 'person' | 'ref'; req?: boolean });
  const GRADES = ['confirmed', 'probable', 'lead', 'rejected', 'unknown'];
  const MILESTONE_KINDS = ['education', 'election', 'office', 'religious', 'legal', 'property', 'honour', 'census', 'membership', 'work', 'military', 'migration', 'residence', 'other'];
  const FACTS: Record<'conflict' | 'battle' | 'organization' | 'occupation' | 'milestone' | 'enslaved', { cols: Col[]; cites?: boolean }> = {
    conflict: { cols: [
      { f: 'name', t: 'text', max: 200, req: true, also: ['title', 'label'] }, { f: 'from_year', t: 'int', also: ['from'] }, { f: 'to_year', t: 'int', also: ['to'] },
      { f: 'summary', t: 'text', max: 3000, long: true }, { f: 'source_url', t: 'text', max: 2000, also: ['url'] }, { f: 'event', c: 'historical_event_id', t: 'text', max: 80, also: ['event_id'] }] },
    battle: { cols: [
      { f: 'conflict', c: 'conflict_id', t: 'ref', req: true, also: ['conflict_id'] }, { f: 'name', t: 'text', max: 200, req: true }, { f: 'place', c: 'place_id', t: 'place' },
      { f: 'date', c: 'from_date_text', t: 'date', year: 'from_year', also: ['from_date', 'from'] }, { f: 'to', c: 'to_date_text', t: 'date', year: 'to_year', also: ['to_date'] },
      { f: 'summary', t: 'text', max: 3000, long: true }, { f: 'source_url', t: 'text', max: 2000, also: ['url'] }] },
    organization: { cols: [
      { f: 'name', t: 'text', max: 200, req: true }, { f: 'place', c: 'place_id', t: 'place' }, { f: 'from_year', t: 'int' }, { f: 'to_year', t: 'int' },
      { f: 'parent', c: 'parent_id', t: 'ref', also: ['parent_id'] }, { f: 'note', t: 'text', max: 2000, long: true }] },
    occupation: { cites: true, cols: [
      { f: 'person', c: 'person_id', t: 'person', req: true }, { f: 'title', t: 'text', max: 200, req: true, also: ['occupation'] }, { f: 'sector', t: 'text', max: 120 },
      { f: 'organization', c: 'organization_id', t: 'org', also: ['employer'] }, { f: 'place', c: 'place_id', t: 'place' },
      { f: 'from', c: 'from_text', t: 'date', year: 'from_year' }, { f: 'to', c: 'to_text', t: 'date', year: 'to_year' }, { f: 'note', t: 'text', max: 2000, long: true }] },
    milestone: { cites: true, cols: [
      { f: 'person', c: 'person_id', t: 'person', req: true }, { f: 'kind', t: 'enum', values: MILESTONE_KINDS, def: 'other' }, { f: 'title', t: 'text', max: 200, req: true },
      { f: 'date', c: 'date_text', t: 'date', year: 'year', also: ['from'] }, { f: 'end', c: 'end_date_text', t: 'date', year: 'end_year', also: ['to'] }, { f: 'place', c: 'place_id', t: 'place' },
      { f: 'text', t: 'text', max: 3000, long: true, also: ['note'] }, { f: 'organization', c: 'organization_id', t: 'org' }, { f: 'outcome', t: 'text', max: 200 }, { f: 'detail', t: 'json' },
      { f: 'grade', t: 'enum', values: GRADES, def: 'unknown' }] },
    enslaved: { cols: [
      { f: 'name', c: 'name_as_written', t: 'text', max: 200, also: ['name_as_written'] }, { f: 'description', t: 'text', max: 2000, long: true }, { f: 'age', c: 'age_text', t: 'text', max: 60, also: ['age_text'] },
      { f: 'est_birth_year', t: 'int' }, { f: 'held_by', c: 'held_by_person_id', t: 'person', also: ['person'] }, { f: 'source', c: 'source_id', t: 'source' },
      { f: 'record', c: 'record_text', t: 'text', max: 600, also: ['record_text'] }, { f: 'date', c: 'record_date_text', t: 'date', year: 'record_year', also: ['record_date_text', 'record_date'] },
      { f: 'place', c: 'place_id', t: 'place' }, { f: 'valuation', c: 'valuation_text', t: 'text', max: 200, also: ['valuation_text'] }, { f: 'disposition_text', t: 'text', max: 600, long: true },
      { f: 'received_by', c: 'received_by_person_id', t: 'person', also: ['to_person_id'] }, { f: 'received_by_name', t: 'text', max: 200 }, { f: 'note', t: 'text', max: 3000, long: true },
      { f: 'linked_person', c: 'linked_person_id', t: 'person', also: ['linked_person_id'] }] },
  };
  /* what a record says of its place: the name, the text as written, the year it is resolved for, and what stands beside it */
  type FactPlace = { key: string; name: string; text: string; year: number | null; cc?: string; rg?: string; lat?: number; lon?: number };
  type Fact = { row: Row; place: FactPlace | null };
  const present = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const word = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s_]+/g, '-') : '');
  /* plain text of the research's own files: angle brackets become look-alike quotes; null when it is not text or too long */
  const cleanText = (v: unknown, max: number, long: boolean): string | null => {
    const s = typeof v === 'number' ? String(v) : v;
    if (typeof s !== 'string') return null;
    const t = (long ? s.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ')).trim().replace(/</g, '‹').replace(/>/g, '›');
    return t.length > max ? null : t;
  };
  const readFact = (kind: keyof typeof FACTS, input: unknown, hasPerson: (id: string) => boolean): Fact => {
    if (!isRow(input)) return bad('not an object');
    const raw = input, row: Row = {};
    let place: FactPlace | null = null, firstYear: number | null = null;
    for (const col of FACTS[kind].cols) {
      const c = col.c ?? col.f;
      let v: unknown;
      for (const k of [col.f, ...(col.also ?? []), c]) if (present(raw[k])) { v = raw[k]; break; }
      /* a record may cite its source as `src: [numbers]` */
      if (col.t === 'source' && v === undefined && Array.isArray(raw.src) && raw.src.length) v = raw.src;
      if (v === undefined) {
        if ('req' in col && col.req) bad(`${col.f} is needed`);
        if (col.t === 'enum') row[c] = col.def;
        else if (col.t === 'date') {
          /* a year given without the date as written is still a year */
          const y = num(raw[col.year]) ?? num(raw[`${col.f}_year`]);
          row[c] = null;
          row[col.year] = y !== null && Number.isInteger(y) ? y : null;
          if (firstYear === null) firstYear = y !== null && Number.isInteger(y) ? y : null;
        } else row[c] = null;
        continue;
      }
      switch (col.t) {
        case 'text': {
          const t = cleanText(v, col.max, col.long === true);
          if (t === null || (t === '' && col.req)) return bad(`${col.f}: not plain text of at most ${col.max} characters`);
          row[c] = t === '' ? null : t;
          break;
        }
        case 'enum': {
          /* the list's own word, or wording that begins with it ("census return") */
          const w = word(v);
          row[c] = col.values.find((x) => x.toLowerCase() === w) ?? col.values.find((x) => x === v) ?? [...col.values].sort((a, b) => b.length - a.length).find((x) => w.startsWith(`${x.toLowerCase()}-`)) ?? col.def;
          break;
        }
        case 'int':
          if (typeof v !== 'number' || !Number.isInteger(v) || Math.abs(v) > 100000) return bad(`${col.f}: not a whole number`);
          row[c] = v;
          break;
        case 'json': {
          const value: unknown = typeof v === 'string' ? { text: cleanText(v, 3000, true) ?? bad(`${col.f} is too long`) } : v;
          if (typeof value !== 'object' || JSON.stringify(value).length > 8000) return bad(`${col.f}: not a small object or a sentence`);
          break;
        }
        case 'person':
          if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(v)) return bad(`${col.f}: not a person id`);
          if (hasPerson(v)) row[c] = v;
          else if (col.req) return bad(`${col.f}: not in the record`);
          else row[c] = null;
          break;
        case 'source':
          for (const n of Array.isArray(v) ? v : [v]) if (typeof n !== 'number' || !Number.isInteger(n)) return bad(`${col.f}: not a source number`);
          break;
        case 'place': {
          const obj = isRow(v) ? v : null, t = cleanText(obj ? obj.place ?? obj.name : v, 160, false);
          if (!t) return bad(`${col.f}: not a place as plain text`);
          /* the country, region and coordinates may stand in the place object or beside it */
          const beside = obj ?? raw;
          const cc = [beside.cc, beside.country].find((x): x is string => typeof x === 'string' && /^[A-Z]{2}$/.test(x));
          const rg = [beside.rg, beside.region].find((x): x is string => typeof x === 'string' && /^[A-Za-z0-9-]{1,12}$/.test(x));
          const lat = num(beside.lat) ?? num(beside.latitude), lon = num(beside.lon) ?? num(beside.longitude);
          const said = placeWritten(t, cc, rg), name = placeName(said), key = placeKey(name);
          row[c] = key || null;
          row.place_text = said;
          if (key) place = { key, name, text: said, year: null, ...(cc ? { cc, ...(rg ? { rg } : {}) } : {}), ...(lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : {}) };
          break;
        }
        case 'org':
          if (!cleanText(v, 200, false)) return bad(`${col.f}: not the id or the name of an organisation`);
          break;
        case 'ref':
          if (typeof v !== 'string' || !/^[A-Za-z0-9_:~.-]{1,200}$/.test(v)) return bad(`${col.f}: not an id`);
          row[c] = v;
          break;
        case 'date': {
          /* the year is read from the date as written; a date that holds none takes the year given beside it */
          const obj = isRow(v) ? v : null, t = cleanText(obj ? obj.text ?? obj.date ?? obj.date_text : v, 80, false);
          if (t === null) return bad(`${col.f}: not a date as written, at most 80 characters`);
          const explicit = num(raw[col.year]) ?? num(raw[`${col.f}_year`]) ?? (obj ? num(obj.year) : null);
          const year = yearIn(t) ?? (explicit !== null && Number.isInteger(explicit) ? explicit : null);
          row[c] = t === '' || /^unknown$/i.test(t) ? null : t;
          row[col.year] = year;
          if (firstYear === null) firstYear = year;
          break;
        }
      }
    }
    /* a place is resolved for the first year the record gives */
    if (place) place.year = firstYear;
    if (kind === 'enslaved' && !row.name_as_written && !row.description) return bad('name or description is needed');
    if (FACTS[kind].cites) for (const n of Array.isArray(raw.src) ? raw.src : typeof raw.source === 'number' ? [raw.source] : []) if (typeof n !== 'number' || !Number.isInteger(n)) return bad('src: not source numbers');
    if (present(raw.id) && (typeof raw.id !== 'string' || !/^[A-Za-z0-9_:~.-]{2,120}$/.test(raw.id))) return bad('id');
    return { row, place };
  };
  /* the place of a record that was read (db/facts.ts `planFact`): made when no row has its spelling; a row that
     was there before this run gets the record's coordinates when it has none; a row this run made is left as it is */
  const placeOfFact = (fact: Fact, made: Set<string>, resolve: boolean): void => {
    const p = fact.place;
    if (!p || made.has(p.key)) return;
    made.add(p.key);
    const old = placeRows.get(p.key);
    if (old) {
      if (p.lat !== undefined && p.lon !== undefined && old.lat === null && old.lon === null) { old.lat = p.lat; old.lon = p.lon; }
      return;
    }
    const where = p.cc ? { cc: p.cc, rg: p.rg } : resolve ? resolvePlace(p.text, p.year) : null;
    placeRows.set(p.key, { name: p.name, cc: where?.cc ?? null, rg: where?.cc ? where.rg ?? null : null, lat: p.lat ?? null, lon: p.lon ?? null });
  };

  /* ---- 0. the seed of wars: a battle's place is a row before any import, with the coordinates the seed gives
     (db/seed.ts `seedConflicts`; nothing is resolved there) ---- */
  {
    const made = new Set<string>();
    for (const c of conflictSeed) {
      const conflict: Row = { ...c };
      delete conflict.sides; delete conflict.battles;
      if (!present(c.id) || !taken(() => readFact('conflict', conflict, () => false))) continue;
      for (const b of Array.isArray(c.battles) ? c.battles : []) {
        const fact = isRow(b) ? taken(() => readFact('battle', { ...b, conflict: c.id }, () => false)) : null;
        if (fact) placeOfFact(fact, made, false);
      }
    }
  }
  const seeded = new Set(placeRows.keys());

  /* ---- 1. the people of people.json (db/records.ts `personRows`, db/people-writer.ts `planPeople`): the places
     of birth (with the country and region the record carries), death, burial and the homes; and each home that
     carries a year. Of two spellings of one place the first is kept, unless it has no country and a later one has. ---- */
  type HomeRow = { person: string; year: number; position: number; basis: 'home' | 'census'; key: string; text: string };
  const homeRows: HomeRow[] = [];
  const personKnown = new Set<string>();
  {
    const all = new Map<string, { name: string; cc: string | null; rg: string | null }>();
    for (const p of out) {
      if (typeof p.id !== 'string' || typeof p.name !== 'string') continue;
      personKnown.add(p.id);
      const own = new Map<string, { cc: string | null; rg: string | null }>();
      const place = (written: unknown, known: { cc: string; rg?: string } | null, year: number | null): void => {
        const name = placeName(written, known?.cc, known?.rg);
        if (!placeKey(name)) return;
        const found = known ?? resolvePlace(name, year), have = own.get(name);
        if (!have || (!have.cc && found?.cc)) own.set(name, { cc: found?.cc || null, rg: found?.rg || null });
      };
      const birthYear = yearIn(p.born?.d), deathYear = yearIn(p.died?.d);
      place(p.born?.p, p.born?.cc ? { cc: p.born.cc, rg: p.born.rg } : null, birthYear);
      place(p.died?.p, null, deathYear);
      place(p.buried?.p, null, deathYear);
      livedPlaces(p.lived).forEach((written, i) => {
        /* a year the research wrote beside a home ("Millbrook (1900 census)") dates it; a home without one stays undated */
        const noted = /\(([^)]*)\)/.exec(written), year = noted ? yearIn(noted[1]) : null;
        place(written, null, birthYear);
        if (year !== null) homeRows.push({ person: p.id, year, position: i, basis: 'home', key: placeKey(placeName(written)), text: written });
      });
      for (const [name, known] of own) {
        const key = placeKey(name), have = all.get(key);
        if (!have || (!have.cc && known.cc)) all.set(key, { name, ...known });
      }
    }
    for (const [key, pl] of all) {
      if (placeRows.has(key)) continue;
      planned.add(key);
      placeRows.set(key, { name: pl.name, cc: pl.cc, rg: pl.rg, lat: null, lon: null });
    }
  }

  /* ---- 2. the places to visit (visit.json): the town as the record already names it, else a new row with the
     country and region of the entry's group ("US-PA") ---- */
  const visitKnown = new Set<string>();
  try {
    const vd: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'visit.json'), 'utf8'));
    for (const e of isRow(vd) && Array.isArray(vd.entries) ? vd.entries : []) {
      if (!isRow(e) || typeof e.id !== 'string' || typeof e.title !== 'string' || visitKnown.has(e.id)) continue;
      visitKnown.add(e.id);
      const parts = [e.town, e.region, e.country].map((x) => placeName(x)).filter((s) => s !== '');
      if (!e.town || !parts.length) continue;
      const names = [parts.join(', '), ...(parts.length > 2 ? [parts.slice(0, 2).join(', ')] : [])], keys = names.map(placeKey);
      if (keys.some((k) => k !== '' && placeRows.has(k)) || !keys[0]) continue;
      const group = typeof e.rg === 'string' ? /^([A-Z]{2})(?:-([A-Za-z0-9]{1,8}))?$/.exec(e.rg) : null;
      planned.add(keys[0]);
      placeRows.set(keys[0], { name: names[0], cc: group ? group[1] : null, rg: group ? group[2] ?? null : null, lat: null, lon: null });
    }
  } catch { /* no places to visit in this build */ }

  /* ---- 3. the chapters: the places of a map block, when a chapter is written in typed blocks (a place named by
     a map is not looked at again in this run, even one that was there before it) ---- */
  const storyKnown = new Set<string>();
  for (const s of stories) {
    if (typeof s.slug !== 'string') continue;
    storyKnown.add(s.slug);
    const mine = new Set<string>();
    for (const b of Array.isArray(s.body) ? s.body : []) {
      if (!isRow(b) || b.type !== 'map' || !Array.isArray(b.places)) continue;
      for (const p of b.places) {
        const name = isRow(p) ? placeName(p.name, typeof p.cc === 'string' ? p.cc : null, typeof p.rg === 'string' ? p.rg : null) : '', key = placeKey(name);
        if (!isRow(p) || !key || mine.has(key)) continue;
        mine.add(key);
        if (planned.has(key)) continue;
        planned.add(key);
        if (!placeRows.has(key)) placeRows.set(key, { name, cc: typeof p.cc === 'string' ? p.cc : null, rg: typeof p.rg === 'string' ? p.rg : null, lat: null, lon: null });
      }
    }
  }

  /* ---- 4. the journeys (core/journeys.ts `validateJourney`, the lenient reading; db/journey-writer.ts `planJourney`) ---- */
  const jFile = ['_supplements/journeys.json', '_journeys.json'].map((f) => path.join(ROOT, 'research', f)).find((f) => fs.existsSync(f));
  const jRead: unknown = jFile ? (() => { try { return JSON.parse(fs.readFileSync(jFile, 'utf8')); } catch { return null; } })() : null;
  const jEntries = jFile ? listIn(jFile, 'journeys', 'journeys') : [];
  const J_KINDS = ['emigration', 'migration', 'relocation', 'voyage', 'military', 'return', 'other'];
  const J_MEANS = ['ship', 'wagon', 'rail', 'road', 'air', 'foot', 'river', 'unknown'];
  const J_ROLES = ['traveller', 'head', 'born-on-the-way', 'died-on-the-way', 'crew'];
  const KIND_WORDS: Record<string, string> = { 'migration-within-a-country': 'migration', 'internal-migration': 'migration', 'military-movement': 'military', immigration: 'emigration', move: 'relocation' };
  const MEANS_WORDS: Record<string, string> = { train: 'rail', railway: 'rail', railroad: 'rail', car: 'road', coach: 'road', bus: 'road', boat: 'ship', steamship: 'ship', sea: 'ship', plane: 'air', walking: 'foot', riverboat: 'river', horse: 'road', horseback: 'road', stagecoach: 'road', canal: 'river', steamboat: 'river' };
  const ROLE_WORDS: Record<string, string> = { 'head-of-party': 'head', passenger: 'traveller', traveler: 'traveller', born: 'born-on-the-way', died: 'died-on-the-way' };
  const pick = (v: unknown, list: string[], words: Record<string, string>, other: string): string => { const w = word(v); return list.includes(w) ? w : words[w] ?? other; };
  const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
  /* text of min to max characters without control characters and angle brackets, else null (core/validate.ts `asText`) */
  const asText = (v: unknown, max: number, multiline: boolean, min = 0): string | null => {
    if (typeof v !== 'string' || v.length > max * 4 + 64) return null;
    let t = v.normalize('NFC').replace(CONTROL, '');
    t = multiline ? t.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() : t.replace(/\s+/g, ' ').trim();
    return t.length < min || t.length > max || /[<>]/.test(t) ? null : t;
  };
  /* plain text of at most max characters; '' for nothing */
  const plain = (v: unknown, max: number, what: string, multiline = false): string => {
    if (v === undefined || v === null || v === '') return '';
    return asText(typeof v === 'number' ? String(v) : v, max, multiline) ?? bad(`${what} must be plain text of at most ${max} characters`);
  };
  const street = (place: string): boolean => /^\s*\d+[a-z]?[\s,]+\S/i.test(place) || /\b\d+\s+(\S+\s+){0,3}(street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|drive|dr\.?|court|ct\.?|boulevard|blvd\.?|terrace|close|crescent|strasse|straße|rue|via)\b/i.test(place) || /\b(apt\.?|apartment|unit|flat|suite|p\.?\s?o\.?\s?box)\s*#?\s*\d+/i.test(place);
  type Hint = { cc?: string; rg?: string; lat?: number; lon?: number };
  /* sources: a built number, "old:<number>", or a key of the file's own list. A keyed source is the built source
     with the same link (without a link: the same title), else one of its own, numbered above every built number
     (by the ledger, so that it keeps that number too) */
  const byUrl = new Map<string, number>(), byTitle = new Map<string, number>(), srcKnown = new Set<number>(), byKey = new Map<string, number>();
  for (const s of srcOut) { if (s.url) byUrl.set(s.url, s.n); if (s.title) byTitle.set(s.title.trim().toLowerCase(), s.n); srcKnown.add(s.n); }
  const jName = jFile ? path.relative(path.join(ROOT, 'research'), jFile).replace(/\.json$/, '') : '';
  const jSources: Row[] = [];
  for (const fsrc of isRow(jRead) && Array.isArray(jRead.sources) ? jRead.sources : []) {
    if (!isRow(fsrc)) continue;
    const key = typeof fsrc.key === 'string' || typeof fsrc.key === 'number' ? String(fsrc.key) : '', title = typeof fsrc.title === 'string' ? fsrc.title.trim() : '';
    if (!key || !title) continue;
    const url = typeof fsrc.url === 'string' ? fsrc.url : '';
    let n = (url ? byUrl.get(url) : undefined) ?? (url ? undefined : byTitle.get(title.toLowerCase()));
    if (n === undefined) {
      n = ledger.journey(jName, key, { title, url, says: fsrc.says });
      const record: Row = { n, title, from: `journeys:${key}` };
      for (const k of ['says', 'quote', 'kind', 'checked']) if (typeof fsrc[k] === 'string' && fsrc[k]) record[k] = fsrc[k];
      if (url) { record.url = url; byUrl.set(url, n); }
      byTitle.set(title.toLowerCase(), n);
      srcKnown.add(n);
      jSources.push(record);
    }
    byKey.set(key, n);
  }
  /* a picture id listed twice would be kept by the import as `<id>--2`: the build has already made every id
     unique (above), so this is the import's guard mirrored, and every id here is its own */
  const mediaKnown = new Set<string>(), mediaTimes = new Map<string, number>();
  for (const m of media) {
    if (typeof m.id !== 'string' || typeof m.file !== 'string') continue;
    const n = (mediaTimes.get(m.id) ?? 0) + 1;
    mediaTimes.set(m.id, n);
    mediaKnown.add(n === 1 ? m.id : `${m.id}--${n}`);
  }
  let jDropped = 0, jRefused = 0;
  const listOf = (v: unknown, max: number, what: string): unknown[] => (v === undefined || v === null ? [] : !Array.isArray(v) || v.length > max ? bad(`${what} must be a list of at most ${max}`) : v);
  const jSeen = new Set<string>();
  /* a journey as it is kept: its ends and stops as written (the places are read off the table at the end) */
  type KeptJourney = { head: Row; from: string; to: string; body: Row; stops: { place: string; date: string; year: number | null; note: string }[]; tail: Row };
  const kept: KeptJourney[] = [];
  for (const entry of jEntries) {
    const id = typeof entry.id === 'string' ? entry.id : '';
    if (!id || jSeen.has(id)) { jRefused++; continue; }
    /* the sources are translated to numbers before the journey is checked: a key the file does not explain is
       left out, and a `src` that is not a list is none */
    const cited: number[] = [];
    for (const k of Array.isArray(entry.src) ? entry.src : []) {
      const old = typeof k === 'string' ? /^old:(\d+)$/.exec(k) : null, n = typeof k === 'number' ? k : old ? Number(old[1]) : byKey.get(String(k));
      if (n === undefined) jDropped++;
      else if (!cited.includes(n)) cited.push(n);
    }
    try {
      let dropped = 0;
      const title = asText(entry.title, 200, false, 3) ?? bad('title: a plain title of 3 to 200 characters');
      if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(id) || id === 'arcs') bad('id');
      const hints = new Map<string, Hint>();
      /* a place written "unknown" (with or without a remark in brackets) is no place: nothing is made for it,
         the end is null, a stop is left out, and a remark is kept at the end of the evidence */
      const remarks: string[] = [];
      /* the vessel, the route and a traveller's age written "unknown" say nothing either: they are left empty,
         the remark of the first two kept at the end of the evidence, a traveller's at the end of that traveller's
         note (core/journeys.ts `validateJourney`) */
      const unknownText = (text: string, what: string, into: string[] = remarks): boolean => {
        const unknown = /^(?:unknown|not known|\?+)\s*(?:[(\[]\s*(.*?)\s*[)\]])?[\s.]*$/i.exec(text);
        if (unknown?.[1]) into.push(`${what[0].toUpperCase()}${what.slice(1)} unknown (${unknown[1]}).`);
        return unknown !== null;
      };
      const free = (v: unknown, max: number, what: string, multiline = false): string => { const text = plain(v, max, what, multiline); return text && unknownText(text, what) ? '' : text; };
      const place = (v: unknown, what: string): string => {
        const at = isRow(v) ? v : {}, text = placeWritten(plain(isRow(v) ? v.place ?? v.name : v, 240, what), typeof at.cc === 'string' ? at.cc : null, typeof at.rg === 'string' ? at.rg : null);
        if (!text) return '';
        if (unknownText(text, what)) return '';
        if (street(text)) return bad(`${what}: a street address`);
        if (isRow(v)) {
          const hint: Hint = {};
          if (typeof v.cc === 'string' && /^[A-Z]{2}$/.test(v.cc)) hint.cc = v.cc;
          if (hint.cc && typeof v.rg === 'string' && /^[A-Za-z0-9-]{1,12}$/.test(v.rg)) hint.rg = v.rg;
          if (typeof v.lat === 'number' && typeof v.lon === 'number' && Math.abs(v.lat) <= 90 && Math.abs(v.lon) <= 180) { hint.lat = v.lat; hint.lon = v.lon; }
          if (Object.keys(hint).length) hints.set(text, { ...(hints.get(text) ?? {}), ...hint });
        }
        return text;
      };
      /* a date as written; the file may give it as {date, year}; "unknown" is no date */
      const date = (v: unknown, what: string): string => { const t = plain(isRow(v) ? v.date ?? v.text ?? v.date_text : v, 160, what); return /^(unknown|not known|\?)$/i.test(t) ? '' : t; };
      /* {date, year}: the year the file places the date at itself (null: it is not placed, whatever the text
         says); a year that is not a whole year from 100 to 2029 is not one, and the text is read */
      const yearOf = (v: unknown, written: string): number | null => {
        if (!isRow(v) || v.year === undefined) return yearIn(written);
        if (v.year === null) return null;
        return typeof v.year !== 'number' || !Number.isInteger(v.year) || v.year < 100 || v.year > 2029 ? yearIn(written) : v.year;
      };
      const from = place(entry.from, 'from'), to = place(entry.to, 'to');
      const depart = date(entry.depart, 'depart'), arrive = date(entry.arrive, 'arrive');
      const vessel = free(entry.vessel, 120, 'vessel'), route = free(entry.route, 600, 'route', true), summary = plain(entry.summary, 3000, 'summary', true);
      let evidence = plain(entry.evidence, 3000, 'evidence', true);
      const dy = yearOf(entry.depart, depart), ay = yearOf(entry.arrive, arrive);
      let event = '';
      if (entry.event !== undefined && entry.event !== null && entry.event !== '') { if (typeof entry.event === 'string') event = entry.event; else dropped++; }
      const stops: KeptJourney['stops'] = [];
      for (const raw of listOf(entry.stops, 30, 'stops')) {
        const where = place(raw, 'A stop');
        if (!where) continue; /* a stop nobody could name is left out, the rest is kept */
        const when = isRow(raw) ? date(raw.date, 'a stop\'s date') : '';
        stops.push({ place: where, date: when, year: yearIn(when), note: isRow(raw) ? plain(raw.note, 300, 'a stop\'s note') : '' });
      }
      const people: Row[] = [];
      for (const raw of listOf(entry.people, 400, 'people')) {
        const pid = isRow(raw) ? raw.id : raw;
        if (typeof pid !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(pid)) { bad('a traveller without an id'); continue; }
        if (people.some((p) => p.id === pid)) continue;
        if (!personKnown.has(pid)) { dropped++; continue; } /* the import takes the id as written: it does not follow merges */
        const r = isRow(raw) ? raw : {}, g = word(r.grade);
        const ageRemark: string[] = [];
        let age = plain(r.age, 120, 'a traveller\'s age'), note = plain(r.note, 300, 'a traveller\'s note');
        if (age && unknownText(age, 'age', ageRemark)) age = '';
        for (const remark of ageRemark) if (!note.includes(remark)) note = `${note}${note ? ' ' : ''}${remark}`.slice(0, 300);
        people.push({ id: pid, role: pick(r.role, J_ROLES, ROLE_WORDS, 'traveller'), age, note, grade: GRADES.includes(g) ? g : '' });
      }
      if (cited.length > 60 || cited.some((n) => !Number.isInteger(n))) bad('src must be a list of at most 60 source numbers');
      const src: number[] = [];
      for (const n of cited) { if (srcKnown.has(n)) src.push(n); else dropped++; }
      const ids = (v: unknown, what: string, known: Set<string>): string[] => {
        const into: string[] = [];
        for (const x of listOf(v, 60, what)) {
          if (typeof x !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(x)) { dropped++; continue; }
          if (into.includes(x)) continue;
          if (known.has(x)) into.push(x); else dropped++;
        }
        return into;
      };
      const mediaIds = ids(entry.media, 'media', mediaKnown), visitIds = ids(entry.places_to_visit, 'places_to_visit', visitKnown), storySlugs = ids(Array.isArray(entry.stories) ? entry.stories.map((x: unknown) => storyMoved.get(String(x)) ?? x) : entry.stories, 'stories', storyKnown);
      for (const remark of remarks) if (!evidence.includes(remark)) evidence = `${evidence}${evidence ? ' ' : ''}${remark}`.slice(0, 3000);
      /* the places it names: a row that was there before this run gets the coordinates the journey gives when it
         has none; a row this run has made is left as it is; a new one takes the country and region the file gives,
         else the resolver's, for the year of the journey */
      const wanted = new Map<string, { name: string; text: string; year: number | null }>();
      const want = (text: string, year: number | null): void => { const name = placeName(text), key = placeKey(name); if (text && key && !wanted.has(key)) wanted.set(key, { name, text, year }); };
      want(from, dy ?? ay);
      want(to, ay ?? dy);
      for (const s of stops) want(s.place, s.year ?? dy ?? ay);
      for (const [key, w] of wanted) {
        const hint = hints.get(w.text), old = seeded.has(key) ? placeRows.get(key) : undefined;
        if (old) {
          if (hint?.lat !== undefined && hint.lon !== undefined && old.lat === null && old.lon === null) { old.lat = hint.lat; old.lon = hint.lon; }
          continue;
        }
        if (planned.has(key)) continue;
        planned.add(key);
        const where = hint?.cc ? { cc: hint.cc, rg: hint.rg } : resolvePlace(w.text, w.year);
        placeRows.set(key, { name: w.name, cc: where?.cc ?? null, rg: where?.cc ? where.rg ?? null : null, lat: hint?.lat ?? null, lon: hint?.lon ?? null });
      }
      jSeen.add(id);
      jDropped += dropped;
      kept.push({
        head: { id, title, kind: pick(entry.kind, J_KINDS, KIND_WORDS, 'other') }, from, to,
        body: { depart: { date: depart, year: dy }, arrive: { date: arrive, year: ay }, means: pick(entry.means, J_MEANS, MEANS_WORDS, 'unknown'), vessel, route, summary, grade: pick(entry.grade, GRADES, {}, 'unknown'), evidence, event },
        stops, tail: { people, src, media: mediaIds, places_to_visit: visitIds, stories: storySlugs, origin: 'import' },
      });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      jRefused++;
    }
  }

  /* ---- 5. the structured file (db/structured.ts): the organisations, then work, the milestones and the records
     of the enslaved; a section is a list, or records keyed by person id. A census milestone is a home. ---- */
  {
    const sFile = path.join(ROOT, 'research', '_supplements', 'structured.json');
    let file: Row | null = null;
    if (fs.existsSync(sFile)) { try { const j: unknown = JSON.parse(fs.readFileSync(sFile, 'utf8')); if (isRow(j)) file = j; } catch { log('homes: structured.json is not valid JSON; ignored'); } }
    const sections: [string, keyof typeof FACTS][] = [['organizations', 'organization'], ['occupations', 'occupation'], ['milestones', 'milestone'], ['enslaved', 'enslaved']];
    for (const [name, kind] of sections) {
      const raw: unknown = file?.[name];
      const entries: unknown[] = Array.isArray(raw) ? raw : isRow(raw) ? Object.entries(raw).flatMap(([person, list]) => (Array.isArray(list) ? list : [list]).map((e: unknown) => (e && typeof e === 'object' ? { person, ...e } : e))) : [];
      entries.forEach((entry, i) => {
        const fact = taken(() => readFact(kind, entry, (id) => personKnown.has(id)));
        if (!fact) return;
        placeOfFact(fact, planned, true);
        const { person_id: person, year, place_id: key, place_text: text } = fact.row;
        if (kind === 'milestone' && fact.row.kind === 'census' && fact.row.grade !== 'rejected' && typeof person === 'string' && typeof year === 'number' && typeof text === 'string')
          homeRows.push({ person, year, position: i, basis: 'census', key: typeof key === 'string' ? key : '', text });
      });
    }
  }

  /* ---- the homes, as db/tree-store.ts reads them: by year, then by the import's position (a home's place in the
     `lived` text, a census's in the milestones); a home and a census of one person in one year at one position:
     the home first, as the database's query orders them (every home is listed here before every census) ---- */
  const homes: HomesData['homes'] = {};
  const inOrder = homeRows.map((h, i) => ({ h, i })).sort((a, b) => (a.h.person < b.h.person ? -1 : a.h.person > b.h.person ? 1 : 0) || a.h.year - b.h.year || a.h.position - b.h.position || a.i - b.i);
  for (const { h } of inOrder) {
    const row = h.key ? placeRows.get(h.key) : undefined;
    /* a census says where someone was in its own year, not for how long; the research's homes have no last year */
    const home: HomeEntry = { year: h.year, endYear: null, place: row ? row.name : h.text, cc: row?.cc ?? '', rg: row?.cc ? row.rg ?? '' : '', lat: row ? row.lat : null, lon: row ? row.lon : null, basis: h.basis };
    (homes[h.person] ??= []).push(home);
  }
  fs.writeFileSync(path.join(dir, 'homes.json'), JSON.stringify({ homes } satisfies HomesData));

  /* ---- the journeys, in the file's order, each end and stop with its row of the table ---- */
  const journeyPlace = (text: string): JourneyPlace | null => {
    if (!text) return null;
    const row = placeRows.get(placeKey(placeName(text)));
    const place: JourneyPlace = { name: row && row.name ? row.name : text, cc: row?.cc ?? '', rg: row && row.cc !== null && row.rg !== null ? row.rg : '' };
    if (row && row.lat !== null && row.lon !== null) { place.lat = row.lat; place.lon = row.lon; }
    return place;
  };
  const journeys: Row[] = kept.map((j) => ({ ...j.head, from: journeyPlace(j.from), to: journeyPlace(j.to), ...j.body, stops: j.stops.map((s) => ({ ...s, place: journeyPlace(s.place) })), ...j.tail }));
  fs.writeFileSync(path.join(dir, 'journeys.json'), JSON.stringify({ journeys, sources: jSources }, null, 1));
  const homeCount = Object.values(homes).reduce((n, list) => n + list.length, 0), homePeople = Object.keys(homes).length;
  console.log(`history ${events.length} events · homes ${homeCount} for ${homePeople} ${homePeople === 1 ? 'person' : 'people'} · journeys ${journeys.length}` + (jSources.length ? ` (${jSources.length} sources of their own)` : '') + (jRefused ? ` · ${jRefused} left out (no id, listed twice, or not a journey the import would take)` : '') + (jDropped ? ` · ${jDropped} references to things this build does not have left out` : ''));
}
fs.mkdirSync(path.join(ROOT, 'api-data'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'api-data/copies.json'), '{\n' + srcOut.filter(s => copies[s.n]).map(s => ` "${s.n}": ${JSON.stringify(copies[s.n])}`).join(',\n') + '\n}\n');
ledger.save(true);
for (const line of ledger.lines()) { log(line); console.log(line); }
fs.writeFileSync(path.join(ROOT, 'research/_merge-report.txt'), report.join('\n') + '\n');
console.log(`people ${out.length} (new ${meta.added}) · ancestors ${ancestors.length} · generations ${meta.generations} · earliest ${earliest} · sources ${srcOut.length} · media ${media.length} · stories ${stories.length}`);
console.log(`saved copies: ${srcOut.filter(s => copies[s.n]).length} of ${srcOut.length} sources -> api-data/copies.json (API only)`);
console.log(`report lines: ${report.length} -> research/_merge-report.txt`);
