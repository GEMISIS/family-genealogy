/* The parts of a supplement that are not people: military service by war, places to see in person,
   and which saved copy of a source exists. Pure functions, called from tools/build.ts.
   Shapes: docs/spec.md, "Service, places to see and saved copies". */
import { placeWritten } from '../services/api/src/core/washington.ts';
import type { ArchiveEntry, Findings, LikenessLead, PersonLike, PersonRef, SavedCopy, ServiceCheckInput, ServiceData, ServiceEntry, SourceKey,
  VisitData, VisitEntry, VisitGrave, VisitRegion, War, WarCount } from './lib/types.ts';

/* ---------- wars: a fixed chronological order, one stable id each ----------
   span: a long stretch of militia or peacetime service rather than one conflict (drawn as a paler band) */
export const WARS: War[] = [
  { id: 'pequot-war', label: 'Pequot War', from: 1636, to: 1638 },
  { id: 'colonial-militia', label: 'Colonial militia', from: 1640, to: 1775, span: 1 },
  { id: 'king-philips-war', label: 'King Philip’s War', from: 1675, to: 1678 },
  { id: 'french-and-indian-war', label: 'French and Indian War', from: 1754, to: 1763 },
  { id: 'american-revolution', label: 'American Revolution', from: 1775, to: 1783 },
  { id: 'state-militia', label: 'State militia in peacetime', from: 1784, to: 1860, span: 1 },
  { id: 'war-of-1812', label: 'War of 1812', from: 1812, to: 1815 },
  { id: 'civil-war', label: 'Civil War', from: 1861, to: 1865 },
  { id: 'world-war-1', label: 'World War I', from: 1917, to: 1918 },
  { id: 'world-war-2', label: 'World War II', from: 1941, to: 1945 },
  { id: 'korean-war', label: 'Korean War era', from: 1950, to: 1953 },
  { id: 'vietnam-war', label: 'Vietnam War era', from: 1964, to: 1975 },
  { id: 'cold-war', label: 'Cold War and later', from: 1947, to: null, span: 1 },
  { id: 'unidentified', label: 'War not identified', from: null, to: null },
];
const WAR_TESTS: [id: string, re: RegExp][] = [
  ['pequot-war', /pequot/i], ['king-philips-war', /king philip/i], ['french-and-indian-war', /french and indian/i],
  ['american-revolution', /revolution/i], ['war-of-1812', /\b1812\b/], ['civil-war', /civil war/i],
  ['world-war-2', /world war (ii|2|two)\b|second world war/i], ['world-war-1', /world war (i|1|one)\b|first world war/i],
  ['korean-war', /korea/i], ['vietnam-war', /vietnam/i], ['cold-war', /cold war/i],
  ['colonial-militia', /colonial/i], ['state-militia', /militia/i],
];
/* the supplement's wording → one or more war ids in timeline order ("Korean War and Vietnam War" is two) */
export function warIds(text: unknown): string[] {
  const t = String(text || ''), hit: string[] = [];
  for (const [id, re] of WAR_TESTS) if (re.test(t) && !hit.includes(id)) hit.push(id);
  /* a named war wins over the militia words that may accompany it */
  const named = hit.filter(id => id !== 'colonial-militia' && id !== 'state-militia');
  const ids = named.length ? named : hit.slice(0, 1);
  const order = WARS.map(w => w.id);
  return ids.sort((a, b) => order.indexOf(a) - order.indexOf(b));
}
/* sides are groups only where the family stood on more than one: Union, Confederate, or both in turn */
export function sideGroup(side?: string | null): string {
  const u = /union/i.test(side || ''), c = /confedera/i.test(side || '');
  return u && c ? 'both' : u ? 'union' : c ? 'confederate' : '';
}
const SIDE_LABEL: Record<string, string> = { union: 'Union', confederate: 'Confederate', both: 'Served on both sides' };
const GRADES: Record<string, 1> = { confirmed: 1, probable: 1, lead: 1 };
const year = (s: unknown): number => { const m = String(s || '').match(/\b(1[5-9]\d\d|20[0-2]\d)\b/); return m ? +m[1] : 0; };
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const who = (r: PersonLike): PersonRef => ({ id: r.id, name: r.name, years: r.years || '', rel: r.rel || '' });

/* F: the supplement; people: {id: built person record}; mapSrc: the supplement's own key → source number
   mapper (the one applySupplement uses); canon: follows merged ids; log: a line for the merge report.
   → { data, cited: {personId: [source numbers]} }  (cited lets the build put a service entry's sources on
   the profile it is shown on, so they are listed and numbered like every other source) */
export interface ServiceContext {
  /** {id: built person record} */
  people: Record<string, PersonLike>;
  /** the supplement's own key → source number mapper */
  mapSrc: (keys?: SourceKey[]) => number[];
  /** follows merged ids */
  canon?: (id: string) => string;
  /** a line for the merge report */
  log?: (line: string) => void;
}
/* an entry while it is put together and sorted: y is the year it is ordered by, dropped before it is returned */
type ServiceDraft = Partial<ServiceEntry> & { id: string; war: string; label: string; y?: number };
type SortableEntry = ServiceEntry & { y?: number };

export function buildService(F: Findings, { people, mapSrc, canon = x => x, log = () => {} }: ServiceContext): { data: ServiceData; cited: Record<string, number[]> } {
  const entries: SortableEntry[] = [], cited: Record<string, number[]> = {};
  const cite = (id: string, ns: number[]): void => { if (ns.length) cited[id] = [...new Set([...(cited[id] || []), ...ns])]; };
  (F.service || []).forEach((e, i) => {
    const pid = e.person_id ? canon(e.person_id) : null, via = !pid && e.mentioned_in ? canon(e.mentioned_in) : null;
    if (pid && !people[pid]) { log(`service: dropped entry ${i + 1} (${e.war || 'no war'}): person ${e.person_id} is no longer in the record`); return; }
    if (!pid && !(via && people[via] && str(e.name))) { log(`service: dropped entry ${i + 1} (${e.war || 'no war'}): ${str(e.name) || 'no name'} is not attached to anyone in the record`); return; }
    const wars = warIds(e.war);
    if (!wars.length) { wars.push('unidentified'); if (!/not identified|unknown/i.test(e.war || '')) log(`service: unrecognised war "${e.war}" on entry ${i + 1}; filed under "War not identified"`); }
    const war = WARS.find(w => w.id === wars[0])!;   /* warIds gives ids of WARS only, and "unidentified" is one of them */
    const src = mapSrc(e.src), sg = sideGroup(e.side), grade = e.identification && GRADES[e.identification] ? e.identification : 'lead';
    const same = (a: string, b: string): boolean => a.replace(/[’']/g, '').toLowerCase() === b.replace(/[’']/g, '').toLowerCase();
    const detail = str(e.war_detail) || (str(e.war) && !same(str(e.war), war.label) && !/^(colonial militia officer|state militia \(peacetime\))$/i.test(str(e.war)) ? str(e.war) : '');
    const rec: ServiceDraft = { id: 's' + (i + 1), war: wars[0], label: war.label };
    if (wars.length > 1) rec.also = wars.slice(1);
    if (detail) rec.detail = detail;
    if (str(e.side)) rec.side = str(e.side);
    if (sg) rec.sg = sg;
    if (pid) {
      const p = people[pid];
      Object.assign(rec, { person: pid, name: p.name, years: p.years || '', rel: p.rel || '' });
      if (p.gen != null && p.gen > 0) rec.gen = p.gen;
      if (p.status === 'lead' || p.possible) rec.unproven = 1; /* the man himself is only a lead to the family */
      cite(pid, src);
    } else {
      /* a relative who has no profile of his own (a son named on his parent's page): "Name (1918–1945), relation" */
      const m = str(e.name).match(/^(.*?)\s*\(([^)]*\d{4}[^)]*)\)(?:,\s*(.*))?$/);
      const viaId = via as string;   /* checked above: an entry without a person of its own names someone in the record */
      Object.assign(rec, { person: null, name: m ? m[1] : str(e.name), years: m ? m[2].replace(/^b\.\s*/, 'b. ') : '', rel: (m && m[3]) || '', via, viaName: people[viaId].name });
      cite(viaId, src);
    }
    Object.assign(rec, { branch: str(e.branch_of_service), unit: str(e.unit), rank: str(e.rank), from: str(e.from), to: str(e.to),
      engagements: arr(e.engagements), fate: str(e.fate), files: arr(e.files), grade, ties: str(e.ties), src });
    rec.y = year(e.from) || year(e.to) || 0;
    entries.push(rec as SortableEntry);   /* every field of an entry has been set by now */
  });
  const order = WARS.map(w => w.id), sgOrder = ['union', 'confederate', 'both', ''], gOrder = ['confirmed', 'probable', 'lead'];
  entries.sort((a, b) => order.indexOf(a.war) - order.indexOf(b.war) || sgOrder.indexOf(a.sg || '') - sgOrder.indexOf(b.sg || '')
    || gOrder.indexOf(a.grade) - gOrder.indexOf(b.grade) || (a.y || 9999) - (b.y || 9999) || a.name.localeCompare(b.name));
  for (const e of entries) delete e.y;
  const wars = WARS.map(w => {
    const mine = entries.filter(e => e.war === w.id || (e.also || []).includes(w.id));
    const sides = ['union', 'confederate', 'both'].filter(s => mine.some(e => e.sg === s)).map(s => ({ id: s, label: SIDE_LABEL[s], count: mine.filter(e => e.sg === s).length }));
    const o: WarCount = { id: w.id, label: w.label, from: w.from, to: w.to, count: mine.length };
    if (w.span) o.span = 1;
    if (sides.length > 1) o.sides = sides;
    return o;
  }).filter(w => w.count);
  const likeness: LikenessLead[] = [];
  for (const l of F.likeness_leads || []) {
    const id = l.person_id ? canon(l.person_id) : '';
    if (!people[id]) { log(`service: dropped a likeness lead: person ${l.person_id} is no longer in the record`); continue; }
    const o: LikenessLead = { ...who(people[id]), description: str(l.description), why: str(l.why_uncertain) };
    if (/^https?:\/\/\S+$/i.test(str(l.url))) o.url = str(l.url);
    likeness.push(o);
  }
  const checks = (F.service_checks || []).filter((c): c is ServiceCheckInput & { person_id: string } => !!(c && c.person_id));
  const data: ServiceData = {
    wars, entries, likeness,
    people: new Set(entries.map(e => e.person || 'name:' + e.name)).size,
    /* men of military age who were looked for and not found in any service record */
    checked: new Set(checks.map(c => canon(c.person_id))).size,
    open: arr(F.open_questions),
  };
  return { data, cited };
}

/* ---------- places to see ---------- */
const KINDS = ['museum object', 'manuscript', 'monument', 'flag', 'battlefield', 'cemetery', 'building', 'marker'];
function relevanceOf(text: unknown): VisitEntry['relevance'] { const t = String(text || '').toLowerCase(); return /names/.test(t) ? 'names' : /context/.test(t) ? 'context' : 'unit'; }
/* `home` (from the family config): the US states within a day's drive of where the family lives, nearest first */
/* a state as the site writes it: "Washington" is the state, and the capital says "D.C." */
export function stateLabel(code: string, names: Record<string, string>): string { return code === 'DC' ? 'Washington, D.C.' : (names[code] || code); }
function countryOf(text: unknown, countryNames?: Record<string, string> | null): { cc: string; label: string } {
  const t = str(text).toLowerCase();
  if (/^(usa|u\.s\.a?\.?|us|united states( of america)?)$/.test(t)) return { cc: 'US', label: 'United States' };
  for (const [cc, name] of Object.entries(countryNames || {})) if (String(name).toLowerCase() === t) return { cc, label: name };
  return { cc: '', label: str(text) || 'Elsewhere' };
}
/* the US state a region text names: "Pennsylvania", "Some County, Pennsylvania", "Washington" (or "Washington State") */
export function usState(region: unknown, names: Record<string, string>): string {
  const parts = placeWritten(str(region)).split(',').map(x => x.trim().toLowerCase()).filter(Boolean).reverse();
  for (const part of parts) {
    if (/^(washington,? )?d\.?c\.?$|^district of columbia$/.test(part)) return 'DC';
    for (const [code, name] of Object.entries(names)) if (String(name).toLowerCase() === part) return code;
  }
  return '';
}
const slug = (s: unknown): string => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/* the media id tools/photos.ts gives a supplement's photo: "<branch without underscores, first word>--<slug of the file name>" */
export function mediaIdFor(photoBranch: unknown, file: unknown): string {
  const base = String(file).split('/').pop()!.replace(/\.[^.]+$/, '');   /* split always gives at least one piece */
  return String(photoBranch).replace(/^_+|_+$/g, '').split('-')[0] + '--' + slug(base);
}
function regionKey(cc: string, rg: string, label: string): string { return cc === 'US' && rg ? 'US-' + rg : cc || slug(label) || 'elsewhere'; }

/** What buildVisit asks of the gazetteer (tools/places.ts as a whole fits). */
export interface PlacesApi {
  REGION_NAME?: Record<string, Record<string, string>>;
  COUNTRY_NAME?: Record<string, string>;
  resolvePlace(placeString: unknown, year?: number | null): { cc: string; rg: string } | null;
  estimateYear(rec: PersonLike): number | null;
}
export interface VisitContext {
  /** {id: built person record} */
  people: Record<string, PersonLike>;
  /** the built media list */
  media?: { id: string }[];
  places: PlacesApi;
  /** the photo lists an entry's image may be named in (default: the supplement's own) */
  photos?: { file?: string }[];
  photoBranch?: string;
  /** family config, home.states: the US states within a day's drive, nearest first */
  home?: string[];
  canon?: (id: string) => string;
  log?: (line: string) => void;
}
/* where a burial place is: a modern country and, in the United States, a state */
interface At { cc: string; rg: string }
interface Burial { p: PersonLike; clean: string; named: string[]; at: At | null }

/* F: the supplement; people: {id: record}; media: the built media list; places: tools/places.ts;
   an entry's image becomes a media id only when a photo list names the file and the built media has it
   → { regions:[{id,label,country,near?,places,graves}], entries:[…], graves:[…], unplaced }
   (the region "elsewhere" holds the burial places whose wording names no state or country; unplaced counts them) */
export function buildVisit(F: Findings, { people, media = [], places, photos, photoBranch = '_supplements', home: homeStates = [], canon = x => x, log = () => {} }: VisitContext): VisitData {
  const HOME: Record<string, number> = Object.fromEntries(homeStates.map((st, i) => [st, i + 1]));
  const usNames = (places.REGION_NAME || {}).US || {}, mediaIds = new Set(media.map(m => m.id));
  /* photos: the photo lists the image may be named in (every hand-checked supplement shares one media id prefix) */
  const listed = new Set((photos || F.photos || []).map(p => p.file));
  const regions = new Map<string, VisitRegion>(), home: Record<string, number> = {};
  const region = (cc: string, rg: string, countryLabel: string): VisitRegion => {
    const id = regionKey(cc, rg, countryLabel);
    let r = regions.get(id);
    if (!r) { r = { id, label: cc === 'US' && rg ? stateLabel(rg, usNames) : countryLabel, country: countryLabel, places: 0, graves: 0 }; if (cc === 'US' && HOME[rg]) { r.near = 1; home[id] = HOME[rg]; } regions.set(id, r); }
    return r;
  };
  const entries: VisitEntry[] = [], covered = new Set<string>();
  (F.places_to_see || []).forEach((e, i) => {
    if (!str(e.title)) return;
    const c = countryOf(e.country, places.COUNTRY_NAME), rg = c.cc === 'US' ? usState(e.region, usNames) : '';
    if (c.cc === 'US' && !rg) log(`places to see: no US state recognised in "${e.region}" (${e.title})`);
    const r = region(c.cc, rg, c.label), ids = [...new Set(arr(e.relates_to).map(canon))];
    for (const id of ids) if (!people[id]) log(`places to see: ${e.title}: person ${id} is no longer in the record`);
    const rec: VisitEntry = { id: 'v' + (i + 1), title: str(e.title), institution: str(e.institution), town: placeWritten(str(e.town)), region: placeWritten(str(e.region)), country: c.label, rg: r.id,
      kind: e.kind !== undefined && KINDS.includes(e.kind) ? e.kind : 'building', relevance: relevanceOf(e.relevance), people: ids.filter(id => people[id]).map(id => who(people[id])),
      what: str(e.what), catalogue: str(e.catalogue), url: /^https?:\/\/\S+$/i.test(str(e.url)) ? str(e.url) : '', visit_note: str(e.visit_note) };
    if (str(e.image)) {
      const mid = mediaIdFor(photoBranch, e.image);
      if (listed.has(e.image) && mediaIds.has(mid)) rec.media = mid;
    }
    if (r.near) rec.near_home = 1;
    r.places++;
    if (rec.kind === 'cemetery' && rec.relevance === 'names') for (const p of rec.people) covered.add(p.id);
    entries.push(rec);
  });
  /* burial places already on people: one line per burial ground, for everyone a card above does not already cover.
     A burial place is sorted into a region by what its own wording allows, in this order:
       1. the text names a state or country (tools/places.ts), with or without its bracketed notes and lot numbers;
       2. the same burial ground is named in full on someone else ("Hill Cemetery" beside "Hill Cemetery, Some Co., PA");
       3. the town in the text is the town of the person's own death, home or birth place, which names the state.
     What is left goes under "Elsewhere". */
  const norm = (t: unknown): string => String(t || '').toLowerCase().replace(/^(probably|possibly|perhaps|near|at)\s+/, '').replace(/[.'’"“”]/g, '').replace(/\s+/g, ' ').trim();
  const LOT = /^(section|sec|lot|lots|grave|graves|block|plot|row|buried|range|division|tier|space)\b/i;
  const resolve = (text: unknown, p: PersonLike): At | null => { const x = text ? places.resolvePlace(text, places.estimateYear(p)) : null; return x && x.cc && !(x.cc === 'US' && !x.rg) ? x : null; };
  const burials: Burial[] = [];
  for (const p of Object.values(people)) {
    const place = p.buried && str(p.buried.p);
    if (!place || covered.has(p.id) || p.status === 'rejected') continue;
    if (/^(none|not recorded|unknown|cremated)\b/i.test(place)) continue;
    const clean = place.replace(/\s*\([^)]*\)/g, '').replace(/\s*;.*$/, '').trim();
    const bits = clean.split(',').map(x => x.trim()).filter(Boolean), named = bits.filter(x => !LOT.test(norm(x)));
    const at = resolve(place, p) || resolve(clean, p) || resolve(named.join(', '), p) || resolve(named.slice(1).join(', '), p);
    burials.push({ p, clean, named, at });
  }
  const byGround = new Map<string, Map<string, At>>();
  const learn = (b: Burial, at: At): void => { for (const k of [norm(b.named[0]) + '|' + norm(b.named[1]), norm(b.named[0])]) { let known = byGround.get(k); if (!known) { known = new Map(); byGround.set(k, known); } known.set(at.cc + '/' + (at.rg || ''), at); } };
  for (const b of burials) if (b.at) learn(b, b.at);
  for (const b of burials.filter(x => !x.at)) {                       /* 3: the town of the person's own places */
    const towns = b.named.slice(1).map(norm).filter(t => t.length > 2), ground = /^(.+?)\s+(cemetery|burying ground|graveyard|churchyard)$/.exec(norm(b.named[0]));
    if (ground && !/\s/.test(ground[1])) towns.push(ground[1]);
    for (const own of [b.p.died && b.p.died.p, b.p.lived, b.p.born && b.p.born.p]) {
      const x = resolve(own, b.p);
      if (x && String(own).replace(/\s*\([^)]*\)/g, '').split(/[,;]/).map(norm).some(part => towns.includes(part))) { b.at = { cc: x.cc, rg: x.rg }; learn(b, b.at); break; }
    }
  }
  for (const b of burials.filter(x => !x.at)) {                       /* 2: the same ground named in full elsewhere */
    const exact = byGround.get(norm(b.named[0]) + '|' + norm(b.named[1])), loose = byGround.get(norm(b.named[0]));
    const hit = exact && exact.size === 1 ? exact : !b.named[1] && loose && loose.size === 1 ? loose : null; /* a town in the text must match too */
    if (hit) b.at = [...hit.values()][0];
  }
  const grounds = new Map<string, VisitGrave>(); let unplaced = 0;
  for (const b of burials) {
    let r: VisitRegion;
    if (b.at) r = region(b.at.cc, b.at.cc === 'US' ? b.at.rg : '', (places.COUNTRY_NAME || {})[b.at.cc] || b.at.cc);
    else { r = region('', '', 'Elsewhere'); unplaced++; }
    const key = r.id + '|' + norm(b.named[0]) + '|' + norm(b.named[1]);
    let g = grounds.get(key);
    if (!g) { g = { place: b.clean, rg: r.id, people: [] }; if (r.near) g.near_home = 1; grounds.set(key, g); }
    if (b.clean.length > g.place.length) g.place = b.clean; /* the fullest wording names the ground */
    g.people.push(who(b.p));
    r.graves++;
  }
  const graves = [...grounds.values()].sort((a, b) => b.people.length - a.people.length || a.place.localeCompare(b.place));
  /* near home first, then the United States by state, then other countries, then what could not be placed */
  const last = (r: VisitRegion): number => (r.id === 'elsewhere' ? 1 : 0);
  const list = [...regions.values()].sort((a, b) => last(a) - last(b) || (b.near || 0) - (a.near || 0) || (home[a.id] || 0) - (home[b.id] || 0) || (a.country === 'United States' ? 0 : 1) - (b.country === 'United States' ? 0 : 1) || a.country.localeCompare(b.country) || a.label.localeCompare(b.label));
  const rOrder = list.map(r => r.id), relOrder = ['names', 'unit', 'context'];
  entries.sort((a, b) => rOrder.indexOf(a.rg) - rOrder.indexOf(b.rg) || relOrder.indexOf(a.relevance) - relOrder.indexOf(b.relevance));
  return { regions: list, entries, graves, unplaced };
}

/* ---------- saved copies of a source (archive/index.json) ----------
   a: one entry of the archive index. → {file?, text?, pdf?, wayback?} as object keys in the archive bucket, or null
   when nothing usable is kept: "sources/0030-….txt" for a file in archive/sources, and "cache/<branch>/<file>.txt"
   for page text a researcher saved by hand under research/<branch>/cache (scripts/sync-archive.ts uploads both).
   A blocked download (a robot check, a login wall) is not a copy. */
export function copyOf(a: ArchiveEntry | null | undefined): SavedCopy | null {
  if (!a) return null;
  const inArchive = (f: unknown): string => (typeof f === 'string' && /^archive\/sources\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f) && !f.includes('..') ? f.slice('archive/'.length) : '');
  const byHand = (f: unknown): string => { const m = typeof f === 'string' && !f.includes('..') && /^research\/([a-z0-9-]+)\/cache\/([A-Za-z0-9][A-Za-z0-9._-]*\.txt)$/.exec(f); return m ? `cache/${m[1]}/${m[2]}` : ''; };
  const c: SavedCopy = {}, served = a.blocked ? '' : inArchive(a.file), rendered = inArchive(a.browser_file);
  if (served || rendered) c.file = served || rendered;
  if (inArchive(a.text) && (!a.blocked || rendered)) c.text = inArchive(a.text);
  else if (byHand(a.browser_file)) c.text = byHand(a.browser_file);
  if (inArchive(a.browser_pdf)) c.pdf = inArchive(a.browser_pdf);
  if (inArchive(a.wayback_file)) c.wayback = inArchive(a.wayback_file);
  return Object.keys(c).length ? c : null;
}
