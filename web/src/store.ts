/* Data layer: one async interface for both modes. Nothing else in the app calls fetch.
   static: reads data/*.json once and answers everything from memory.
   api:    calls /api/* with the session cookies, X-FH: 1 on writes, refresh-and-retry on 401, and a request the
           gateway turned away sent again a little later (retry.ts). */
import type { Topology } from 'topojson-specification';
import { A, FH } from './core.ts';
import { knownYears } from './year.ts';
import { readPages, readParts } from './parts.ts';
import type { PartRead, ReadPart } from './parts.ts';
import { BLOCKED_WORDS, isBlocked, patiently } from './retry.ts';
import { localPeople } from './local-people.ts';
import type { LocalPeople } from './local-people.ts';
import { nav } from './nav.ts';
import { birthName, nameWords, sameName } from './person-match.ts';
import type { NamesakesAnswer } from './person-match.ts';
import { knownPlaces, placesLike, recordCountries } from './place-known.ts';
import type { KnownPlacesAnswer, KnownPlacesAsk } from './place-known.ts';
import type {
  AncestorsAnswer, HomeAnswer, PeopleAnswer,
  Action, ActionBase, ActionBrief, ActionDetail, ActionEdit, ActionNote, ActionReportAnswer, ActionReportInput, ActionsData, ActionsFile,
  ActionStatusInput, Attachment, BirthEvents, Born, CopyKind, CreatedToken, DecisionInput, InvitationInput, Invite, InviteInput, LightPerson,
  Media, Meta, OkAnswer, OpenResearch, Person, PersonalToken, AssistantConnection, PersonDetail, PersonRef, PersonWall, PlacesFile,
  ProfileUpdate, Proposal, ProposalDecisionInput, ProposalInput, RecheckInput, RegisterInput, Relationship,
  RemovedSuggestion, RemovedUpload, ResearchScope, SearchParams, SearchResult, ServiceData, ServiceView, SignInStep, Source, SourcesParams,
  SourcesResult, SourceView, StoreError, Story, Subtree, Suggestion, SuggestionInput, TotpSetup, TreePerson, UploadTicket, User, VisitData, Wall,
  WallBrief, WallDetail, WallsData, WallsFile,
} from './types.ts';

export type Mode = 'api' | 'static';

/** The second step of signing in. login() answers {next:"code", factor, sentTo, canEmail} or {next:"setup", factors};
    these continue it (the server knows which sign-in by an HttpOnly cookie) and answer the same way, or {user} when
    the person is signed in, or {next:"signin"} when they must sign in again. */
export interface StoreMfa {
  state(): Promise<SignInStep>;
  code(code: string): Promise<SignInStep>;
  emailInstead(): Promise<SignInStep>;
  setupTotp(): Promise<TotpSetup>;
  setupVerify(code: string, emailBackup?: boolean | null): Promise<SignInStep>;
  setupEmail(): Promise<SignInStep>;
}

export interface StoreAdmin {
  suggestions(status?: string): Promise<Suggestion[]>;
  removeSuggestion(id: string, reason: string): Promise<RemovedSuggestion>;
  removeUpload(id: string, reason: string): Promise<RemovedUpload>;
  decide(id: string, body: DecisionInput): Promise<{ suggestion?: Suggestion }>;
  /** `canEmail`: the site can send an invitation itself. */
  invites(): Promise<{ invites: Invite[]; canEmail: boolean }>;
  /** Emails an invitation; its link is told to nobody. */
  emailInvite(f: InvitationInput): Promise<Invite>;
  /** Emails it again: a new link, and the one before stops working. */
  sendInviteAgain(id: string, message: string): Promise<Invite>;
  /** → the invite with its `code`: the only time the code is shown */
  createInvite(f: InviteInput): Promise<Invite>;
  /** The link of an invite an assistant made (each time a new one). */
  inviteLink(id: string): Promise<Invite>;
  revokeInvite(id: string): Promise<OkAnswer>;
  /** "Help wanted": proposed actions, and an action's status and wording */
  proposals(status?: string): Promise<Proposal[]>;
  decideProposal(id: string, body: ProposalDecisionInput): Promise<Proposal>;
  actionStatus(id: string, body: ActionStatusInput): Promise<Action>;
  /** fields: the new wording; null puts the built wording back */
  editAction(id: string, fields: ActionEdit | null): Promise<Action>;
}

export interface Store {
  mode: Mode;
  /** lower case, accents removed: the form search text is compared in */
  norm(s: unknown): string;
  /** the record changed on the server (an approved patch, or a republished snapshot): re-ask on next use;
      the index is revalidated with its ETag, so an unchanged record costs one 304 */
  invalidate(): void;
  /** fn is called when the session has ended and could not be refreshed (api mode) */
  onAuthRequired(fn: () => void): void;
  /** Told when the API says this account may not see the record any more; true when the page is leaving for the setup. */
  onUnsettled(fn: () => boolean): void;

  /* ---- the record (both modes) ---- */
  meta(): Promise<Meta>;
  index(): Promise<LightPerson[]>;
  /** Everyone and every picture, and the version of the record they were read from (0 in static mode). `rev`: the
      newest version seen, so what is held is read again when it is of an older one. Pages go through
      `A.everyone()` (people-cache.ts). */
  everyone(rev?: number): Promise<{ people: LightPerson[]; media: Media[]; rev: number }>;
  /** Some people by id or by the word of their address, 100 at most, as `as` sees them (default: the member's own
      person, else the first root). Pages go through `A.need`, which keeps them. */
  people(words: readonly string[], as?: string | null): Promise<PeopleAnswer>;
  /** What Home shows: its person, the numbers, the people its tree draws. */
  home(as?: string | null): Promise<HomeAnswer>;
  /** One person's direct ancestors in Ahnentafel order, a page at a time (`after`: the `next` of the page before). */
  ancestors(id: string, o?: { leads?: boolean; after?: string | null; limit?: number; as?: string | null }): Promise<AncestorsAnswer>;
  /** → {person, sources, media, service, visit, actions, wall}: service = the service entries shown on this
      profile (the person's own, or a relative's who has no profile), visit = the places to see that relate to them */
  person(id: string): Promise<PersonDetail>;
  search(o?: SearchParams): Promise<SearchResult>;
  /** Who is in the record by this name, or by another name they go by (person-match.ts `sameName`): 5 unless `limit`
      says (20 at most), `exclude` (100 ids at most) left out. A name of one word is nobody's: nothing is asked. */
  namesakes(name: string, o?: { limit?: number; exclude?: readonly string[]; as?: string | null }): Promise<NamesakesAnswer>;
  /** The places the record uses: every country of them, the most used first, and the towns asked for. */
  knownPlaces(o?: KnownPlacesAsk): Promise<KnownPlacesAnswer>;
  /** → {root, people:[light + depth (+ lead:true when only reached through a possible parent)], truncated} */
  tree(root: string, up?: number | string, down?: number | string, leads?: boolean): Promise<Subtree>;
  stories(): Promise<Story[]>;
  story(slug: string): Promise<Story>;
  sources(o?: SourcesParams): Promise<SourcesResult>;
  media(): Promise<Media[]>;
  /** service by war, with the source records the entries cite; null when not built */
  service(): Promise<ServiceView | null>;
  /** places to see: {regions, entries, graves, unplaced}; null when not built */
  visit(): Promise<VisitData | null>;
  /** "Help wanted": {updated, resources, actions:[… each with state]} */
  actions(): Promise<ActionsData>;
  action(id: string): Promise<ActionDetail>;
  /** "Where the trail stops": {built, counts, total, walls:[brief…]} (every end of line; the views filter) */
  walls(): Promise<WallsData>;
  /** one wall's whole file */
  wall(id: string): Promise<WallDetail>;
  /** every birth as a nameless event, for the Places globe and its time slider; null when the build predates it */
  births(): Promise<BirthEvents | null>;
  /** bundled map geometry (web/geo/*.json); resolves null when the files are not there */
  geo(name: string): Promise<Topology | null>;

  /* ---- links ---- */
  /** where an attached file opens ('' in static mode) */
  uploadHref(id: string): string;
  /** where a saved copy of a source opens ('' in static mode) */
  copyHref(n: number | string, kind: CopyKind | string): string;
  /** milliseconds since the API last answered (0 in static mode) */
  idle(): number;

  /* ---- everything below needs the API: in static mode it rejects with code "unsupported" ---- */
  /** → {label, inverse, path}: label is what a is to b, inverse what b is to a; {label:null} when no link is on record */
  relationship(a: string, b: string): Promise<Relationship>;
  /** research scope (family rule: a branch is open when it is a direct line or a member consented) */
  researchScope(personId: string): Promise<ResearchScope>;
  researchOpen(): Promise<OpenResearch>;

  /* "Help wanted" and "Where the trail stops" */
  takeAction(id: string): Promise<Action>;
  releaseAction(id: string): Promise<Action>;
  noteAction(id: string, text: string): Promise<ActionNote>;
  /** a report is an ordinary suggestion: {answers:[…in the order of bring_back], details, personId?, sources, attachments:[upload ids]} */
  reportAction(id: string, body: ActionReportInput): Promise<ActionReportAnswer>;
  proposeAction(body: ProposalInput): Promise<Proposal>;
  myProposals(): Promise<Proposal[]>;
  /** the report of a re-check: {item?, outcome, result, details?, sources, attachments?} */
  reportRecheck(id: string, body: RecheckInput): Promise<Suggestion>;
  /** sends one file to storage → {id, name, type, size}; the id is what a suggestion or a report names under `attachments` */
  upload(file: File): Promise<Attachment>;

  /* account */
  me(): Promise<User>;
  updateMe(f: ProfileUpdate): Promise<User>;
  login(email: string, password: string): Promise<SignInStep>;
  /** the same-origin path the person was headed for before they had to sign in, or null */
  authNext(): Promise<string | null>;
  mfa: StoreMfa;
  register(f: RegisterInput): Promise<SignInStep>;
  confirmEmail(email: string, code: string): Promise<OkAnswer>;
  resend(email: string): Promise<OkAnswer>;
  forgot(email: string): Promise<OkAnswer>;
  reset(email: string, code: string, password: string): Promise<OkAnswer>;
  logout(): Promise<OkAnswer>;
  /** Every browser of the account, this one included; `assistants`: every connected assistant and personal token as well. */
  signOutEverywhere(assistants: boolean): Promise<OkAnswer>;
  tokens(): Promise<PersonalToken[]>;
  createToken(label: string, admin?: boolean): Promise<CreatedToken>;
  deleteToken(id: string): Promise<OkAnswer>;
  /** Whether one token, or one connected assistant, may act as an administrator. */
  setTokenAdmin(id: string, admin: boolean): Promise<OkAnswer>;
  setConnectionAdmin(id: string, admin: boolean): Promise<OkAnswer>;
  /** the assistants connected to this account (OAuth), and disconnecting one */
  connections(): Promise<AssistantConnection[]>;
  deleteConnection(id: string): Promise<OkAnswer>;

  /* suggestions */
  suggest(s: SuggestionInput): Promise<Suggestion>;
  mySuggestions(): Promise<Suggestion[]>;

  admin: StoreAdmin;
}

/* Only the static build says "static". Without js/config.js (it is generated when the site is served or
   deployed) the app is the online one. */
const MODE: Mode = FH.mode === 'static' ? 'static' : 'api';
let onAuth: (() => void) | null = null;
let unsettled: () => boolean = () => false;

type Dated = { born?: Born; years?: string };
/** An answer that is a list, or an object that carries the list under a key (or under `items`). */
type Listed<T> = T[] | Partial<Record<string, T[]>> | null | undefined;

function norm(s: unknown): string { return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
function yearOf(p: Dated): number { const m = knownYears((p.born && p.born.d) || p.years).match(/\b(1[4-9]\d\d|20\d\d)\b/); return m ? +m[1] : 0; }
function byBirth(a: Dated, b: Dated): number { return (yearOf(a) || 9999) - (yearOf(b) || 9999); }
function byGen(a: LightPerson, b: LightPerson): number { return (a.gen == null ? 99 : a.gen) - (b.gen == null ? 99 : b.gen) || byBirth(a, b); }
function byName(a: LightPerson, b: LightPerson): number { return a.name.localeCompare(b.name); }
function fail(status: number, code: string, message?: string, body?: Record<string, unknown>): StoreError { return Object.assign(new Error(message || code), body ? { status, code, body } : { status, code }); }
function num(v: number | string | null | undefined, d: number, max?: number): number { let n = parseInt(String(v), 10); if (isNaN(n) || n < 0) n = d; return max != null ? Math.min(n, max) : n; }
function list<T>(j: Listed<T>, key: string): T[] { return Array.isArray(j) ? j : (j && (j[key] || j.items)) || []; }
function isRecord(j: unknown): j is Record<string, unknown> { return typeof j === 'object' && j !== null; }
function isStoreError(e: unknown): e is StoreError { return isRecord(e) && !!e.code; }
function direct(p: LightPerson): boolean { return (p.gen ?? 0) > 0; }

/* ================= static mode ================= */
interface Db {
  full: Record<string, Person>;
  L: LightPerson[];
  P: Record<string, LightPerson>;
  KIDS: Record<string, string[]>;
  S: Record<number, Source>;
  M: Record<string, Media>;
  cited: Record<number, PersonRef[]>;
  sources: Source[];
  media: Media[];
  stories: Story[];
  meta: Meta;
  /** what the API answers about people, from the files (made when first asked) */
  answers: LocalPeople | null;
}

function light(p: Person): LightPerson {
  /* everything but the heavy fields */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { bio, timeline, src, evidence, summary, wall, changes, media, buried, lived, aka, ...rest } = p;
  const o: LightPerson = {
    ...rest,
    q: norm([p.name, ...(p.aka || []), (p.born || {}).p, (p.died || {}).p, p.lived].filter(Boolean).join(' ')),
    bp: (p.born || {}).p || '',
    nsrc: (p.src || []).length,
  };
  const b = p.born || {};
  if (b.cc) { o.bc = b.cc; if (b.rg) o.br = b.rg; if (b.then) o.bt = b.then; if (b.q) o.bq = b.q; }
  return o;
}
/* optional data files (service by war, places to see): null when a data build predates them. They are the
   data build's own output, read as the shapes it writes; the readers below still default what they rely on. */
interface Extras {
  'service.json'?: Promise<ServiceData | null>;
  'visit.json'?: Promise<VisitData | null>;
  'actions.json'?: Promise<ActionsFile | null>;
  'walls.json'?: Promise<WallsFile | null>;
}
const extras: Extras = {};
function extra<K extends keyof Extras>(f: K): NonNullable<Extras[K]> {
  const had = extras[f];
  if (had) return had;
  const p: NonNullable<Extras[K]> = fetch(nav.asset('data/' + f), { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  extras[f] = p;
  return p;
}
/* a wall as a line in a list (the same fields GET /api/walls gives) */
function wallBrief(w: Wall): WallBrief {
  const s = w.searched || [], o: WallBrief = { id: w.id, name: w.name, years: w.years || '', rel: w.rel || '', status: w.status || '', group: w.group || '', area: w.area || '', place: (w.where || {}).place || '', verdict: w.verdict, last_checked: w.last_checked || '',
    searched: s.length, nothing: s.filter((x) => x.result === 'nothing').length, recheck: (w.recheck || []).length };
  if (w.gen) o.gen = w.gen; if (w.possible) o.possible = w.possible; if (w.stale) o.stale = 1;
  return o;
}
/* an action as a profile or a wall lists it (the static site has no state: everything is open) */
function actionBrief(a: ActionBase): ActionBrief {
  return { id: a.id, title: a.title, kind: a.kind, value: a.value, question: a.question || '', cost: a.cost || '', time: a.time || '', who: a.who || '', status: 'open' };
}
function settles(a: ActionBase, id: string): boolean { return (a.settles || []).some((q) => q.id === id); }
/* every source number a person cites: their own list, then each timeline entry's (repeats included) */
function citedBy(p: Person): number[] { return (p.src || []).concat(...(p.timeline || []).map((t) => t.s || [])); }

let db: Promise<Db> | null = null;
function load(): Promise<Db> {
  if (db) return db;
  function get<T>(f: string): Promise<T> {
    return fetch(nav.asset('data/' + f), { credentials: 'same-origin' }).then((r): Promise<T> => {
      if (!r.ok) throw fail(r.status, 'load', 'data/' + f + ' answered ' + r.status);
      return r.json();
    });
  }
  const loading = Promise.all([get<Person[]>('people.json'), get<Source[]>('sources.json'), get<Media[]>('media.json'), get<Story[]>('stories.json'), get<Meta>('meta.json')]).then((r) => {
    const d: Db = { full: {}, L: [], P: {}, KIDS: {}, S: {}, M: {}, cited: {}, sources: r[1], media: r[2], stories: r[3], meta: r[4], answers: null };
    r[0].forEach((p) => { const l = light(p); if (!l.parents) l.parents = []; if (!l.spouses) l.spouses = []; d.full[p.id] = p; d.P[p.id] = l; d.L.push(l); d.KIDS[p.id] = []; });
    r[0].forEach((p) => {
      (p.parents || []).forEach((id) => { if (d.KIDS[id]) d.KIDS[id].push(p.id); });
      const seen: Record<number, 1> = {};
      citedBy(p).forEach((n) => {
        if (seen[n]) return; seen[n] = 1; (d.cited[n] = d.cited[n] || []).push({ id: p.id, name: p.name });
      });
    });
    d.sources.forEach((s) => { d.S[s.n] = s; });
    d.media.forEach((m) => { d.M[m.id] = m; });
    return d;
  });
  db = loading;
  loading.catch(() => { db = null; });
  return loading;
}
/* breadth-first walk from one person; next(id) gives the neighbours */
function walk(d: Db, start: string, next: (id: string) => string[], maxDepth?: number): Record<string, number> {
  const depth: Record<string, number> = {}, q = [start];
  let i = 0; depth[start] = 0;
  while (i < q.length) {
    const id = q[i++], dd = depth[id];
    if (maxDepth != null && dd >= maxDepth) continue;
    next(id).forEach((x) => { if (depth[x] == null && d.P[x]) { depth[x] = dd + 1; q.push(x); } });
  }
  return depth;
}
function ups(d: Db, leads?: boolean) { return (id: string): string[] => { const p = d.P[id]; return p ? (p.parents || []).concat(leads ? p.leadParents || [] : []) : []; }; }
function downs(d: Db) { return (id: string): string[] => d.KIDS[id] || []; }
function subtree(d: Db, id: string, relation: string): Record<string, 1> {
  const set: Record<string, 1> = {};
  if (relation !== 'descendants') { const a = walk(d, id, ups(d)); for (const k in a) set[k] = 1; }
  if (relation !== 'ancestors') { const b = walk(d, id, downs(d)); for (const k in b) set[k] = 1; }
  return set;
}

let pn: Promise<PlacesFile | null> | null = null;
function placeNames(): Promise<PlacesFile | null> {
  if (!pn) pn = fetch(nav.asset('data/places.json'), { credentials: 'same-origin' }).then((r): Promise<PlacesFile> | null => (r.ok ? r.json() : null)).catch(() => null);
  return pn;
}
/* bundled map geometry (web/geo/*.json); resolves null when the files are not there. Whoever writes
   js/config.js says so with FH.geo (the static build, the CDK deployment and the local server all
   look for web/geo/countries-110m.json), so a site without the files never asks for them. */
const geoCache: Record<string, Promise<Topology | null>> = {};
function geo(name: string): Promise<Topology | null> {
  if (!FH.geo) return Promise.resolve(null);
  if (!geoCache[name]) geoCache[name] = fetch(nav.asset('geo/' + name), { credentials: 'same-origin' }).then((r): Promise<Topology> | null => (r.ok ? r.json() : null)).catch(() => null);
  return geoCache[name];
}

/** The part of the store both modes answer: the record itself. */
type Reading = Pick<Store, 'meta' | 'index' | 'everyone' | 'people' | 'home' | 'ancestors' | 'person' | 'search' | 'namesakes' | 'knownPlaces' | 'tree' | 'stories' | 'story' | 'sources' | 'media' | 'service' | 'visit' | 'actions' | 'action' | 'walls' | 'wall' | 'births' | 'geo'>;

/* "Help wanted": {updated, resources, actions:[… each with state]}. The static site has no state: everything is open. */
function localActions(): Promise<ActionsData> {
  return extra('actions.json').then((file) => {
    const a: Partial<ActionsFile> & { actions: ActionBase[] } = file && Array.isArray(file.actions) ? file : { updated: '', resources: [], actions: [] };
    return { updated: a.updated || '', resources: a.resources || [], actions: a.actions.map((x): Action => Object.assign({}, x, { state: { status: 'open' as const, notes: 0, reports: 0 } })) };
  });
}

/* the people at the centre, as people-cache.ts finds them in the index: the first is whose view it is */
function answersOf(d: Db): LocalPeople {
  const root = d.L.find((p) => p.gen === 0) || d.L.find((p) => p.side === 'r');
  return (d.answers ||= localPeople(d.L, d.P, d.KIDS, (id) => id, root ? root.id : null));
}
/* a name that `sameName` finds nobody by, or that no form takes */
const NOBODY: NamesakesAnswer = { rev: 0, as: null, people: [], whole: [], also: {}, cast: [] };
function nobodys(name: string): boolean { return name.length > 200 || nameWords(name).length < 2; }
/* the places of the read-only build: the homes and the journeys are read by the pages' own readers, which are only
   fetched for this (they import the store) */
let placesKnown: Promise<ReturnType<typeof knownPlaces>> | null = null;
function localPlaces(): Promise<ReturnType<typeof knownPlaces>> {
  return (placesKnown ||= Promise.all([load(), import('./times-api.ts').then((m) => m.timesApi.residences()).catch(() => ({})), import('./journeys-api.ts').then((m) => m.journeysApi.list()).catch(() => [])]).then(([d, homes, journeys]) =>
    knownPlaces(d.L, Object.values(homes).flatMap((l) => l.map((h) => ({ name: h.place, cc: h.cc, rg: h.rg }))).concat(journeys.flatMap((j) => [j.from, j.to, ...j.via]).filter((x) => x !== null)))));
}
const local: Reading = {
  namesakes: (name, o = {}) => (nobodys(name) ? Promise.resolve(NOBODY) : load().then((d) => {
    const not = new Set(o.exclude || []), hits = sameName(name, d.L.filter((p) => !not.has(p.id)).map((p) => ({ id: p.id, name: p.name, aka: (d.full[p.id].aka || []).concat(birthName(d.full[p.id]) || []) })), Math.min(o.limit || 5, 20)), ids = hits.map((h) => h.person.id);
    const seen = answersOf(d).people(ids, o.as), up = [...new Set(seen.people.flatMap((p) => p.parents))].filter((id) => ids.indexOf(id) < 0);
    return { rev: 0, as: seen.as ?? null, people: seen.people, whole: hits.filter((h) => h.whole).map((h) => h.person.id), also: Object.fromEntries(hits.flatMap((h) => (h.also ? [[h.person.id, h.also]] : []))), cast: answersOf(d).people(up, o.as).people };
  })),
  knownPlaces: (o = {}) => localPlaces().then(({ known, count }) => ({ rev: 0, countries: recordCountries(count).map((cc): [string, number] => [cc, count[cc]]), places: placesLike(known, { q: (o.q || '').trim(), cc: o.cc || '', rg: o.rg || '', limit: Math.min(o.limit || 20, 300) }) })),
  meta: () => load().then((d) => ({ ...d.meta, anyLeads: d.L.some((p) => (p.leadParents || []).length > 0) })),
  index: () => load().then((d) => d.L),
  everyone: () => load().then((d) => ({ people: d.L, media: d.media, rev: 0 })),
  people: (words, as) => load().then((d) => answersOf(d).people(words, as)),
  /* the confirmed line is walked by the code of the tree on Home, which is loaded with it */
  home: (as) => Promise.all([load(), import('./tree3d-shape.ts')]).then(([d, m]) => answersOf(d).home({ as, media: d.media, line: m.confirmedAncestors })),
  ancestors: (id, o) => load().then((d) => { const a = answersOf(d).ancestors(id, o); if (!a) throw fail(404, 'not_found', 'No one with that reference is in the record.'); return a; }),
  /* → {person, sources, media, service, visit}: service = the service entries shown on this profile (the
     person's own, or a relative's who has no profile), visit = the places to see that relate to them */
  person: (id) =>
    Promise.all([load(), extra('service.json'), extra('visit.json'), extra('actions.json'), extra('walls.json')]).then((r): PersonDetail => {
      const d = r[0], p = d.full[id];
      if (!p) throw fail(404, 'not_found', 'No one with that reference is in the record.');
      const seen: Record<number, 1> = {}, src: Source[] = [];
      citedBy(p).forEach((n) => { if (!seen[n] && d.S[n]) { seen[n] = 1; src.push(d.S[n]); } });
      const w = (r[4]?.walls || []).filter((x) => x.id === id)[0];
      const wall: PersonWall | null = w ? Object.assign(wallBrief(w), { verdict_why: w.verdict_why || '', not_yet: (w.not_yet || []).slice(0, 5) }) : null;
      return { person: p, sources: src, media: (p.media || []).map((m) => d.M[m]).filter(Boolean),
        service: (r[1]?.entries || []).filter((e) => e.person === id || (!e.person && e.via === id)),
        visit: (r[2]?.entries || []).filter((e) => (e.people || []).some((q) => q.id === id)),
        actions: (r[3]?.actions || []).filter((a) => settles(a, id)).map(actionBrief),
        wall };
    }),
  /* service by war: {wars, entries, likeness, people, checked, open, sources:[the source records the entries cite]}; null when not built */
  service: () =>
    Promise.all([load(), extra('service.json')]).then((r): ServiceView | null => {
      const d = r[0], sv = r[1], seen: Record<number, 1> = {}, src: Source[] = [];
      if (!sv || !Array.isArray(sv.entries)) return null;
      sv.entries.forEach((e) => { (e.src || []).forEach((n) => { if (!seen[n] && d.S[n]) { seen[n] = 1; src.push(d.S[n]); } }); });
      return Object.assign({}, sv, { sources: src });
    }),
  actions: localActions,
  action: (id) =>
    Promise.all([localActions(), extra('walls.json')]).then((r): ActionDetail => {
      const d = r[0], a = d.actions.filter((x) => x.id === id)[0], walls = r[1]?.walls || [];
      if (!a) throw fail(404, 'not_found', 'That action is not on the list.');
      return { action: a, resource: d.resources.filter((x) => x.id === a.resource)[0] || null, notes: [], reports: [],
        walls: walls.filter((w) => (a.settles || []).some((q) => q.id === w.id)).map((w) => ({ id: w.id, name: w.name, verdict: w.verdict })) };
    }),
  /* "Where the trail stops": {built, counts, total, walls:[brief…]} (every end of line; the views filter) and one wall's whole file */
  walls: () =>
    extra('walls.json').then((d): WallsData => {
      const all = (d && d.walls) || [];
      return { built: (d && d.built) || '', counts: (d && d.counts) || { total: 0, open: 0, stale: 0, verdict: {}, branch: {} }, total: all.length, walls: all.map(wallBrief) };
    }),
  wall: (id) =>
    Promise.all([extra('walls.json'), extra('actions.json')]).then((r): WallDetail => {
      const w = (r[0]?.walls || []).filter((x) => x.id === id)[0];
      if (!w) throw fail(404, 'not_found', 'There is no end-of-line file for that person.');
      return { wall: w, reports: [], actions: (r[1]?.actions || []).filter((a) => settles(a, id)).map(actionBrief) };
    }),
  /* places to see: {regions, entries, graves, unplaced}; null when not built */
  visit: () => extra('visit.json').then((v) => (v && Array.isArray(v.entries) ? v : null)),
  search: (params) => {
    const o = params || {};
    return load().then((d) => {
      const words = norm(o.q).split(/\s+/).filter(Boolean), set = o.within && d.P[o.within] ? subtree(d, o.within, o.relation || 'both') : null;
      const out = d.L.filter((p) => {
        if (set && !set[p.id]) return false;
        if (o.group && p.group !== o.group) return false;
        if (o.status && p.status !== o.status) return false;
        /* the starting person's sides, as the colours are (start.ts) */
        if (o.side && ((typeof A.side === 'function' && A.side(p.id)) || p.side) !== o.side) return false;
        if (o.photo && !p.photo) return false;
        if (o.ancestorsOnly && !direct(p)) return false;
        if (o.country && p.bc !== o.country) return false;
        if (o.region && p.br !== o.region) return false;
        for (let i = 0; i < words.length; i++) if (p.q.indexOf(words[i]) < 0) return false;
        return true;
      });
      out.sort(o.order === 'name' ? byName : o.order === 'born' ? byBirth : byGen);
      const off = num(o.offset, 0), lim = num(o.limit, 50, 500);
      return { total: out.length, people: out.slice(off, off + lim) };
    });
  },
  tree: (root, up, down, leads) =>
    load().then((d): Subtree => {
      if (!d.P[root]) throw fail(404, 'not_found', 'No one with that reference is in the record.');
      const a = walk(d, root, ups(d, leads), num(up, 4, 12)), proven = leads ? walk(d, root, ups(d, false), num(up, 4, 12)) : a, b = walk(d, root, downs(d), num(down, 0, 6)), out: TreePerson[] = [];
      /* same shape as GET /api/tree: depth is signed, lead marks people reached only through a possible parent */
      for (const k in a) { const p: TreePerson = Object.assign({}, d.P[k], { depth: a[k] }); if (proven[k] == null) p.lead = true; out.push(p); }
      for (const k in b) if (k !== root && a[k] == null) out.push(Object.assign({}, d.P[k], { depth: -b[k] }));
      return { root, people: out, truncated: false };
    }),
  stories: () => load().then((d) => d.stories.map((s) => { const c = Object.assign({}, s); delete c.body; return c; })),
  story: (slug) =>
    load().then((d) => {
      const s = d.stories.find((x) => x.slug === slug) || d.stories.find((x) => Array.isArray(x.was) && x.was.includes(slug));
      if (!s) throw fail(404, 'not_found', 'That chapter is not in the record.');
      return s;
    }),
  sources: (params) => {
    const o = params || {};
    return load().then((d): SourcesResult => {
      const q = norm(o.q).split(/\s+/).filter(Boolean);
      const out = d.sources.filter((s) => {
        if (o.kind && s.kind !== o.kind) return false;
        if (o.opened && s.checked !== 'opened') return false;
        const t = norm(s.title + ' ' + (s.says || '') + ' ' + (s.quote || ''));
        for (let i = 0; i < q.length; i++) if (t.indexOf(q[i]) < 0) return false;
        return true;
      });
      const off = num(o.offset, 0), lim = num(o.limit, 100, 500);
      let saved = 0, linkOnly = 0;
      /* across the whole record, as the API counts them: a copy is kept, or there is a link and no copy */
      d.sources.forEach((s) => { if (s.kept) saved++; else if (s.url) linkOnly++; });
      return { total: out.length, saved, linkOnly, sources: out.slice(off, off + lim).map((s): SourceView => { const c = d.cited[s.n] || []; return Object.assign({}, s, { citedBy: c.slice(0, 8), citedCount: c.length }); }) };
    });
  },
  media: () => load().then((d) => d.media),
  /* every birth as a nameless event, for the Places globe and its time slider (written by the data build):
     {then:[name…], rows:[[year, cc, rg, then, flags, n]…], names:{CC|CC/RG: name}}; null when the build predates it */
  births: () => placeNames().then((pj) => (pj && pj.births && Array.isArray(pj.births.rows) ? pj.births : null)),
  geo,
};

/* ================= api mode ================= */
type Query = Record<string, string | number | boolean | null | undefined>;
interface CallOpts {
  /** an /api/auth/* call (no refresh dance) */
  auth?: boolean;
  /** second attempt after a refresh */
  retried?: boolean;
  headers?: Record<string, string>;
  /** told the ETag the answer came with */
  tagged?: (tag: string) => void;
}
/** What a 304 answers with instead of a body. */
interface NotModified { notModified: true }

function qs(o: Query): string {
  const parts: string[] = [];
  Object.keys(o || {}).forEach((k) => { const v = o[k]; if (v === '' || v == null || v === false) return; parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v === true ? 1 : v)); });
  return parts.length ? '?' + parts.join('&') : '';
}
function raw(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Response> {
  const h: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method, credentials: 'same-origin', headers: h };
  if (method !== 'GET') h['X-FH'] = '1';
  Object.keys(headers || {}).forEach((k) => { h[k] = (headers || {})[k]; });
  if (body !== undefined) { h['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  /* (renewing a session twice does no harm either) */
  return patiently(() => fetch(path, init), method === 'GET' || path === '/api/auth/refresh');
}
function parse(r: Response): Promise<unknown> { return r.text().then((t): unknown => { try { return t ? JSON.parse(t) : {}; } catch (e) { return {}; } }); }
function friendly(status: number): string {
  if (status === 403) return 'You do not have permission to do that.';
  if (status === 404) return 'That could not be found.';
  if (status === 429) return 'Too many attempts. Wait a minute and try again.';
  if (status >= 500) return 'The server ran into a problem. Try again in a moment.';
  return 'The request could not be completed (' + status + ').';
}
/* turned away for the number of requests, by the firewall or by the API's throttle */
function tooMany(r: Response): StoreError { return isBlocked(r) ? fail(429, 'blocked', BLOCKED_WORDS) : fail(429, 'http_429', friendly(429)); }
/* the words of an error answer: {error, message} */
function word(j: unknown, key: string): string { const v = isRecord(j) ? j[key] : ''; return typeof v === 'string' ? v : v ? String(v) : ''; }

/* What keeps the people the answers carry (people-cache.ts): it is shown every answer that names the version of the
   record it was read from, with the mark it gave when the answer was asked for. */
export interface Learner {
  mark(): number;
  learn(answer: Record<string, unknown>, mark: number): void;
  /** how `a` is tied to `b` */
  tie(a: string, b: string, answer: Partial<Relationship> & { rev?: number }, mark: number): void;
  /** the newest version of the record seen */
  rev(): number;
}
let learner: Learner | null = null;
export function teach(l: Learner): void { learner = l; }
/* sent with a request about people, so that a server still holding an older record reads it again first */
function rev(): number | '' { return (learner && learner.rev()) || ''; }

let refreshing: Promise<boolean> | null = null;
/* whether there is a new session; a renewal that was turned away for the number of requests, met a fault of the server or
   never got there says nothing of the session, and fails with that: nobody is signed out for it, and no draft lost */
function refresh(): Promise<boolean> {
  if (!refreshing) {
    const p = raw('POST', '/api/auth/refresh').then((r) => { if (r.status === 429) throw tooMany(r); if (r.status >= 500) throw fail(r.status, 'http_' + r.status, friendly(r.status)); return r.ok; }, () => { throw fail(0, 'network', 'Could not reach the server. Check your connection and try again.'); });
    refreshing = p;
    const over = (): void => { setTimeout(() => { refreshing = null; }, 0); };
    p.then(over, over);
  }
  return refreshing;
}
function signedOut(): never { clearCache(); if (onAuth) onAuth(); throw fail(401, 'signin', 'Your session has ended. Sign in again to continue.'); }
/* The answer of the API, as parsed JSON (a 304 answers {notModified: true}). */
function send(method: string, path: string, body?: unknown, options?: CallOpts): Promise<unknown> {
  const opts = options || {}, mark = learner ? learner.mark() : 0;
  return raw(method, path, body, opts.headers).then((r): Promise<unknown> | NotModified => {
    if (r.status === 401 && !opts.auth) {
      if (opts.retried) return signedOut();
      /* an expired ID token says {error:"expired"}; a missing one (the cookie lapsed with it) gets the same one refresh */
      return refresh().then((ok) => (ok ? send(method, path, body, { retried: true, headers: opts.headers, tagged: opts.tagged }) : signedOut()));
    }
    if (r.status === 304) return { notModified: true };
    if (isBlocked(r)) throw tooMany(r);
    return parse(r).then((j) => {
      /* the account was unlinked, or is to say who it is again, while this page was open: nothing it holds is theirs to
         see now (router.ts). Said as an ended session is, which no page shows a message for */
      if (r.status === 403 && /^(?:unlinked|identity_required)$/.test(word(j, 'error')) && unsettled()) { clearCache(); throw fail(403, 'signin', word(j, 'message')); }
      if (!r.ok) throw fail(r.status, word(j, 'error') || 'http_' + r.status, word(j, 'message') || friendly(r.status), isRecord(j) ? j : undefined);
      lastOk = Date.now();
      if (opts.tagged) opts.tagged(r.headers.get('etag') || '');
      if (learner && isRecord(j) && typeof j.rev === 'number') learner.learn(j, mark);
      return j;
    });
  }, (e: unknown) => {
    if (isStoreError(e)) throw e;
    throw fail(0, 'network', 'Could not reach the server. Check your connection and try again.');
  });
}
/* The one place an answer of the API is given its type: the shapes are the API's contract (types.ts mirrors
   them), and the readers below still default every field they rely on, as they always did. */
function call<T>(method: string, path: string, body?: unknown, opts?: CallOpts): Promise<T> {
  return send(method, path, body, opts).then((j) => j as T);
}
function notFoundIsNull(e: StoreError): null { if (e.status === 404) return null; throw e; }

/* one part of a long list (`?part=N`, parts.ts), asked for with the ETag held */
function partOf<B>(route: string): ReadPart<B> {
  return (n, newest, held) => {
    let tag = '';
    return send('GET', route + qs({ part: n, rev: Math.max(newest, rev() || 0) || '' }), undefined, { headers: held ? { 'If-None-Match': held } : {}, tagged: (t) => { tag = t; } })
      .then((j) => (isRecord(j) && j.notModified ? null : ({ body: j, tag } as PartRead<B>)));
  };
}
/* the bodies of every part of a long list, in order */
function everyPart<B>(route: string): Promise<B[]> { return readParts(partOf<B>(route)).then((r) => r.parts.map((p) => p.body)); }
type MediaPart = Listed<Media>;
function mediaOf(parts: MediaPart[]): Media[] { return parts.flatMap((j) => list(j, 'media')); }
function revOf(part: unknown): number { return isRecord(part) && typeof part.rev === 'number' ? part.rev : 0; }
/* "Where the trail stops" is paged by offset: this many thousand at most, and the page says when it stops short */
const WALL_PAGES = 20;
function allWalls(): Promise<WallsData> {
  let head: WallsData;
  return readPages((offset) => call<WallsData>('GET', '/api/walls' + qs({ limit: 1000, offset: offset || '' })).then((d) => { head = head || d; return { total: d.total, rows: d.walls }; }), WALL_PAGES)
    .then((r) => ({ ...head, total: r.total, walls: r.rows }));
}

interface Cache {
  meta?: Promise<Meta>;
  index?: Promise<LightPerson[]>;
  stories?: Promise<Story[]>;
  media?: Promise<MediaPart[]>;
  births?: Promise<BirthEvents | null>;
  service?: Promise<ServiceView | null>;
  visit?: Promise<VisitData | null>;
  walls?: Promise<WallsData>;
}
type IndexPart = { people?: LightPerson[] };
/* the index as last read: its parts with their ETags, and the people of all of them joined */
let held: { parts: PartRead<IndexPart>[]; people: LightPerson[] } | null = null, cache: Cache = {}, stale = false, lastOk = 0;
function clearCache(): void { cache = {}; held = null; stale = false; }
function once<K extends keyof Cache>(key: K, fn: () => NonNullable<Cache[K]>): NonNullable<Cache[K]> {
  const had = cache[key];
  if (had) return had;
  const p = fn();
  cache[key] = p;
  p.catch(() => { delete cache[key]; });
  return p;
}
const enc = encodeURIComponent;
/* the version of the record the pictures held were read from (null: none held, or on their way) */
let mediaRev: number | null = null;
function mediaParts(): Promise<MediaPart[]> { return once('media', () => { mediaRev = null; return everyPart<MediaPart>('/api/media').then((parts) => { mediaRev = revOf(parts[0]); return parts; }); }); }

const remote: Store = {
  mode: MODE,
  norm,
  invalidate,
  onAuthRequired, onUnsettled,
  meta: () => once('meta', () => call<Meta>('GET', '/api/meta' + qs({ rev: rev() }))),
  index: () => {
    if (cache.index && !stale) return cache.index;
    const prev = cache.index ? held : null;
    stale = false;
    const p = readParts(partOf<IndexPart>('/api/index'), prev && prev.parts).then((r) => {
      if (r.unchanged && prev) return prev.people;
      held = { parts: r.parts, people: r.parts.flatMap((x) => x.body.people || []) };
      return held.people;
    });
    cache.index = p;
    p.catch(() => { delete cache.index; });
    return p;
  },
  everyone: (newest = 0) => {
    /* a newer record has been seen: what is held of the older one is asked about again */
    if (held && revOf(held.parts[0].body) < newest) stale = true;
    if (mediaRev !== null && mediaRev < newest) delete cache.media;
    return Promise.all([remote.index(), mediaParts()]).then(([people, media]) => ({ people, media: mediaOf(media), rev: Math.min(held ? revOf(held.parts[0].body) : 0, revOf(media[0])) }));
  },
  /* the words are ids and slugs, and the commas between them stay as they are: the address has room for fewer when they are escaped */
  people: (words, as) => call<PeopleAnswer>('GET', '/api/people?ids=' + words.map(enc).join(',') + qs({ as, rev: rev() }).replace('?', '&')),
  home: (as) => call<HomeAnswer>('GET', '/api/home' + qs({ as, rev: rev() })),
  ancestors: (id, o = {}) => call<AncestorsAnswer>('GET', '/api/people/' + enc(id) + '/ancestors' + qs({ leads: o.leads, after: o.after, limit: o.limit, as: o.as, rev: rev() })),
  person: (id) => call<PersonDetail>('GET', '/api/people/' + enc(id) + qs({ rev: rev() })),
  search: (params) => {
    const o = params || {};
    return call<Partial<SearchResult>>('GET', '/api/search' + qs({ q: o.q, within: o.within, relation: o.within ? o.relation || 'both' : '', group: o.group, status: o.status, side: o.side, photo: o.photo ? 1 : '', ancestorsOnly: o.ancestorsOnly ? 1 : '', country: o.country, region: o.region, order: o.order, limit: o.limit, offset: o.offset, as: o.as, rev: rev() }))
      .then((j) => ({ total: j.total || 0, people: j.people || [] }));
  },
  namesakes: (name, o = {}) => (nobodys(name) ? Promise.resolve(NOBODY) : call<NamesakesAnswer>('GET', '/api/namesakes' + qs({ name, limit: o.limit, exclude: (o.exclude || []).join(','), as: o.as, rev: rev() }))),
  knownPlaces: (o = {}) => call<KnownPlacesAnswer>('GET', '/api/places/known' + qs({ q: o.q, cc: o.cc, rg: o.rg, limit: o.limit, rev: rev() })),
  /* the same table as static mode, from GET /api/places/births; null when the API does not have the route yet */
  births: () => once('births', () => call<BirthEvents | null>('GET', '/api/places/births').then((j) => (j && Array.isArray(j.rows) ? j : null), notFoundIsNull)),
  geo,
  /* → {root, people:[light + depth (+ lead:true when only reached through a possible parent)], truncated} */
  tree: (root, up, down, leads) =>
    call<Partial<Subtree>>('GET', '/api/tree' + qs({ root, up, down, leads: leads ? 1 : '' })).then((j) => ({ root: j.root || root, people: j.people || [], truncated: !!j.truncated })),
  /* → {label, inverse, path}: label is what a is to b, inverse what b is to a; {label:null} when no link is on record */
  relationship: (a, b) => {
    const mark = learner ? learner.mark() : 0;
    return call<Partial<Relationship>>('GET', '/api/relationship' + qs({ a, b, rev: rev() })).then((j) => { if (learner) learner.tie(a, b, j, mark); return { label: j.label || null, inverse: j.inverse || null, path: j.path || [], tie: j.tie, possible: j.possible }; });
  },
  stories: () => once('stories', () => call<Listed<Story>>('GET', '/api/stories').then((j) => list(j, 'stories'))),
  story: (slug) => call<Story & { story?: Story }>('GET', '/api/stories/' + enc(slug)).then((j) => j.story || j),
  sources: (params) => {
    const o = params || {};
    return call<Partial<SourcesResult>>('GET', '/api/sources' + qs({ q: o.q, kind: o.kind, opened: o.opened ? 1 : '', limit: o.limit, offset: o.offset }))
      .then((j) => ({ total: j.total || 0, sources: j.sources || [], saved: j.saved, linkOnly: j.linkOnly }));
  },
  /* the same shapes as static mode; null while the published data predates them (the API answers 404) */
  service: () => once('service', () => call<ServiceView | null>('GET', '/api/service').then((j) => (j && Array.isArray(j.entries) ? j : null), notFoundIsNull)),
  visit: () => once('visit', () => call<VisitData | null>('GET', '/api/visit').then((j) => (j && Array.isArray(j.entries) ? j : null), notFoundIsNull)),
  /* "Where the trail stops": every end of line in brief (the views filter), one wall's whole file, and the report of a re-check
     (an ordinary suggestion: {item?, outcome, result, details?, sources, attachments?}) */
  walls: () => once('walls', allWalls),
  wall: (id) => call<WallDetail>('GET', '/api/walls/' + enc(id)),
  reportRecheck: (id, body) => call<{ suggestion: Suggestion }>('POST', '/api/walls/' + enc(id) + '/recheck', body).then((j) => j.suggestion),
  /* "Help wanted" (the list changes as people take and report, so it is asked for each time) */
  actions: () => call<Partial<ActionsData>>('GET', '/api/actions').then((j) => ({ updated: j.updated || '', resources: j.resources || [], actions: j.actions || [] })),
  action: (id) => call<ActionDetail>('GET', '/api/actions/' + enc(id)),
  takeAction: (id) => call<{ action: Action }>('POST', '/api/actions/' + enc(id) + '/take', {}).then((j) => j.action),
  releaseAction: (id) => call<{ action: Action }>('POST', '/api/actions/' + enc(id) + '/release', {}).then((j) => j.action),
  noteAction: (id, text) => call<{ note: ActionNote }>('POST', '/api/actions/' + enc(id) + '/notes', { text }).then((j) => j.note),
  /* a report is an ordinary suggestion: {answers:[…in the order of bring_back], details, personId?, sources, attachments:[upload ids]} */
  reportAction: (id, body) => call<ActionReportAnswer>('POST', '/api/actions/' + enc(id) + '/report', body),
  proposeAction: (body) => call<{ proposal: Proposal }>('POST', '/api/actions', body).then((j) => j.proposal),
  myProposals: () => call<Listed<Proposal>>('GET', '/api/actions/proposals').then((j) => list(j, 'proposals')),
  /* An attachment: ask the API for an upload (it answers with a presigned PUT that fixes the type and the exact
     size), then send the file straight to storage. The file never passes through the API, and no cookies go
     with it. → {id, name, type, size}; the id is what a suggestion or a report names under `attachments`. */
  upload: (file) =>
    call<{ upload: UploadTicket }>('POST', '/api/uploads', { name: file.name, type: file.type, size: file.size }).then((j) => {
      const up = j.upload;
      return fetch(up.url, { method: up.method || 'PUT', headers: up.headers || {}, body: file, credentials: 'omit', referrerPolicy: 'no-referrer' }).then((r): Attachment => {
        if (!r.ok) throw fail(r.status, 'upload_failed', 'The file could not be stored (' + r.status + '). Try attaching it again.');
        return { id: up.id, name: up.name, type: up.type, size: up.size };
      }, () => { throw fail(0, 'network', 'The file could not be sent. Check your connection and try again.'); });
    }),
  uploadHref: (id) => '/api/uploads/' + enc(id) + '/file',
  /* Where a saved copy of a source opens: GET /api/sources/{n}/copy?kind=text|file|pdf|wayback answers with a
     short-lived link into the archive. Only a source number and a kind are ever sent. */
  copyHref: (n, kind) => '/api/sources/' + enc(n) + '/copy?kind=' + enc(kind),
  /* milliseconds since the API last answered: a plain link (a saved copy) needs the hour-long session cookie to be fresh */
  idle: () => Date.now() - lastOk,
  media: () => mediaParts().then(mediaOf),

  /* account */
  /* `approvalsWaiting` (changes waiting for the member's answer) comes beside the user: it is kept on it */
  me: () => call<{ user: User; approvalsWaiting?: number }>('GET', '/api/me').then((j) => (typeof j.approvalsWaiting === 'number' ? Object.assign(j.user, { approvalsWaiting: j.approvalsWaiting }) : j.user)),
  updateMe: (f) => call<{ user: User }>('PATCH', '/api/me', f).then((j) => j.user),
  login: (email, password) => call<SignInStep>('POST', '/api/auth/login', { email, password }, { auth: true }),
  /* Where the person was headed before they had to sign in: GET /api/auth/next → {next: "/oauth/authorize?…"}
     (an MCP client's OAuth request) or {next: "/oauth/connections"}, or {next: null}. Resolves the path to
     go to, or null (also when the route is missing or nothing is pending). Only those two same-origin
     paths are ever returned, whatever the server says. */
  authNext: () =>
    raw('GET', '/api/auth/next').then((r): Promise<unknown> | unknown => (r.ok ? parse(r) : {}), (): unknown => ({})).then((j) => {
      const next = isRecord(j) ? j.next : null;
      if (typeof next !== 'string' || !/^\/oauth\/(authorize(\?|$)|connections$)/.test(next)) return null;
      try { const url = new URL(next, location.origin); return url.origin === location.origin && (url.pathname === '/oauth/authorize' || url.pathname === '/oauth/connections') ? url.pathname + url.search : null; } catch (e) { return null; }
    }),
  /* The second step of signing in. login() answers {next:"code", factor, sentTo, canEmail} or {next:"setup", factors};
     these continue it (the server knows which sign-in by an HttpOnly cookie) and answer the same way, or {user} when
     the person is signed in, or {next:"signin"} when they must sign in again. */
  mfa: {
    state: () => call<SignInStep>('GET', '/api/auth/mfa', undefined, { auth: true }),
    code: (code) => call<SignInStep>('POST', '/api/auth/mfa/code', { code }, { auth: true }),
    emailInstead: () => call<SignInStep>('POST', '/api/auth/mfa/email', {}, { auth: true }),
    setupTotp: () => call<TotpSetup>('POST', '/api/auth/mfa/setup/totp', {}, { auth: true }),
    setupVerify: (code, emailBackup) => call<SignInStep>('POST', '/api/auth/mfa/setup/verify', { code, emailBackup: !!emailBackup }, { auth: true }),
    setupEmail: () => call<SignInStep>('POST', '/api/auth/mfa/setup/email', {}, { auth: true }),
  },
  register: (f) => call<SignInStep>('POST', '/api/auth/register', f, { auth: true }),
  confirmEmail: (email, code) => call<OkAnswer>('POST', '/api/auth/confirm', { email, code }, { auth: true }),
  resend: (email) => call<OkAnswer>('POST', '/api/auth/resend', { email }, { auth: true }),
  forgot: (email) => call<OkAnswer>('POST', '/api/auth/forgot', { email }, { auth: true }),
  reset: (email, code, password) => call<OkAnswer>('POST', '/api/auth/reset', { email, code, password }, { auth: true }),
  logout: () => call<OkAnswer>('POST', '/api/auth/logout', {}, { auth: true }).then((j) => { clearCache(); return j; }, (e: unknown) => { clearCache(); throw e; }),
  signOutEverywhere: (assistants) => call<OkAnswer>('POST', '/api/me/sign-out-everywhere', { assistants }).then((j) => { clearCache(); return j; }),
  tokens: () => call<Listed<PersonalToken>>('GET', '/api/me/tokens').then((j) => list(j, 'tokens')),
  createToken: (label, admin) => call<CreatedToken>('POST', '/api/me/tokens', admin ? { label, admin: true } : { label }),
  setTokenAdmin: (id, admin) => call<OkAnswer>('PATCH', '/api/me/tokens/' + enc(id), { admin }),
  setConnectionAdmin: (id, admin) => call<OkAnswer>('PATCH', '/api/me/connections/' + enc(id), { admin }),
  deleteToken: (id) => call<OkAnswer>('DELETE', '/api/me/tokens/' + enc(id)),
  connections: () => call<Listed<AssistantConnection>>('GET', '/api/me/connections').then((j) => list(j, 'connections')),
  deleteConnection: (id) => call<OkAnswer>('DELETE', '/api/me/connections/' + enc(id)),

  /* research scope (family rule: a branch is open when it is a direct line or a member consented) */
  researchScope: (personId) => call<ResearchScope & { research?: ResearchScope }>('GET', '/api/research/scope' + qs({ personId })).then((j) => j.research || j),
  researchOpen: () => call<OpenResearch>('GET', '/api/research/open'),

  /* suggestions */
  suggest: (s) => call<Suggestion & { suggestion?: Suggestion }>('POST', '/api/suggestions', s).then((j) => j.suggestion || j),
  mySuggestions: () => call<Listed<Suggestion>>('GET', '/api/suggestions?mine=1').then((j) => list(j, 'suggestions')),

  /* admin */
  admin: {
    suggestions: (status) => call<Listed<Suggestion>>('GET', '/api/admin/suggestions' + qs({ status })).then((j) => list(j, 'suggestions')),
    removeSuggestion: (id, reason) => call<RemovedSuggestion>('POST', '/api/admin/suggestions/' + enc(id) + '/remove', { reason }),
    removeUpload: (id, reason) => call<RemovedUpload>('POST', '/api/admin/uploads/' + enc(id) + '/remove', { reason }),
    decide: (id, body) => call<{ suggestion?: Suggestion }>('POST', '/api/admin/suggestions/' + enc(id) + '/decision', body).then((j) => { if (body.patch) { stale = true; delete cache.births; delete cache.service; delete cache.visit; } return j; }),
    invites: () => call<{ invites: Invite[]; canEmail?: boolean }>('GET', '/api/admin/invites').then((j) => ({ invites: j.invites || [], canEmail: j.canEmail === true })),
    emailInvite: (f) => call<{ invite: Invite }>('POST', '/api/admin/invites/email', f).then((j) => j.invite),
    sendInviteAgain: (id, message) => call<{ invite: Invite }>('POST', '/api/admin/invites/' + enc(id) + '/send', message ? { message } : {}).then((j) => j.invite),
    createInvite: (f) => call<Invite & { invite?: Invite }>('POST', '/api/admin/invites', f).then((j) => j.invite || j),
    inviteLink: (id) => call<{ invite: Invite }>('POST', '/api/admin/invites/' + enc(id) + '/link').then((j) => j.invite),
    revokeInvite: (id) => call<OkAnswer>('DELETE', '/api/admin/invites/' + enc(id)),
    /* "Help wanted": proposed actions, and an action's status and wording */
    proposals: (status) => call<Listed<Proposal>>('GET', '/api/admin/actions/proposals' + qs({ status })).then((j) => list(j, 'proposals')),
    decideProposal: (id, body) => call<{ proposal: Proposal }>('POST', '/api/admin/actions/proposals/' + enc(id) + '/decision', body).then((j) => j.proposal),
    actionStatus: (id, body) => call<{ action: Action }>('POST', '/api/admin/actions/' + enc(id) + '/status', body).then((j) => j.action),
    editAction: (id, fields) => call<{ action: Action }>('PATCH', '/api/admin/actions/' + enc(id), { fields }).then((j) => j.action),
  },
};

/* the record changed on the server (an approved patch, or a republished snapshot): re-ask on next use;
   the index is revalidated with its ETag, so an unchanged record costs one 304 */
function invalidate(): void { if (MODE === 'api') { stale = true; delete cache.meta; delete cache.media; delete cache.stories; delete cache.births; delete cache.service; delete cache.visit; delete cache.walls; } }
function onAuthRequired(fn: () => void): void { onAuth = fn; }
function onUnsettled(fn: () => boolean): void { unsettled = fn; }

/* ================= the static site: reads only ================= */
const unsupported = (): Promise<never> => Promise.reject(fail(0, 'unsupported', 'This needs the online version of the site.'));
const offline: Store = {
  mode: MODE,
  norm,
  invalidate,
  onAuthRequired, onUnsettled,
  ...local,
  uploadHref: () => '',
  /* the static site is published without the archive of saved copies: nothing to open */
  copyHref: () => '',
  idle: () => 0,
  relationship: unsupported, researchScope: unsupported, researchOpen: unsupported,
  me: unsupported, updateMe: unsupported, login: unsupported, authNext: unsupported, register: unsupported, confirmEmail: unsupported, resend: unsupported,
  forgot: unsupported, reset: unsupported, logout: unsupported, signOutEverywhere: unsupported, tokens: unsupported, createToken: unsupported, deleteToken: unsupported, setTokenAdmin: unsupported, setConnectionAdmin: unsupported, connections: unsupported, deleteConnection: unsupported,
  suggest: unsupported, mySuggestions: unsupported,
  takeAction: unsupported, releaseAction: unsupported, noteAction: unsupported, reportAction: unsupported, proposeAction: unsupported, myProposals: unsupported,
  upload: unsupported, reportRecheck: unsupported,
  mfa: { state: unsupported, code: unsupported, emailInstead: unsupported, setupTotp: unsupported, setupVerify: unsupported, setupEmail: unsupported },
  admin: {
    suggestions: unsupported, removeSuggestion: unsupported, removeUpload: unsupported, decide: unsupported, invites: unsupported, createInvite: unsupported, emailInvite: unsupported, sendInviteAgain: unsupported,
    inviteLink: unsupported, revokeInvite: unsupported, proposals: unsupported, decideProposal: unsupported, actionStatus: unsupported, editAction: unsupported,
  },
};

export const store: Store = MODE === 'api' ? remote : offline;

/* For the api-only modules that came with the database of record (setup, my story, life view, the admin
   pages): they keep their own typed calls beside their views and go through the same `call` as everything
   else (session cookies, X-FH on writes, refresh-and-retry on 401, errors as ApiError). Never used in
   static mode: those screens do not exist there. */
export { call as api, enc, everyPart, qs };

