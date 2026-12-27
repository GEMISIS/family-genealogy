/* Proposing a journey or a structured fact (api mode only): what the forms share, and how a proposal
   reads once it is sent.

   A proposal is a suggestion like any other (`POST /api/suggestions`): it needs a source, it waits for an
   administrator, and approving it writes the record. A journey travels in `journey`, in the one written form
   the API checks (`JourneyRecord`, services/api/src/core/journeys.ts, `validateJourney`); a structured fact in
   `fact: {type, …}` (services/api/src/db/facts.ts, `readFact`). Everyone else a proposal names must be open
   for research (`403 branch_closed`, naming the person); what a member proposes about themselves needs nobody's
   consent. The sender may take back a proposal that still waits (`POST /api/suggestions/{id}/withdraw`): to
   change one, the new version is sent and the old one withdrawn.

   - story.ts uses this for a member's own "I moved" (the API's story routes take no journey, so a member's
     own journey is a `journey` suggestion about themselves, with their own account as its source);
   - send-dialog.ts for "A journey they made" and "A record that says something different" on a person's page;
   - "My suggestions" and the administrators' review card show a proposed journey or fact through
     `journeyDraftHtml` / `factDraftHtml` (A.suggestionBody), so it reads as a journey, not as raw fields;
     `v.journeyDraft(suggestion, box)` puts the same summary into a box of another module's page. They write people's
     names, so a page asks for `draftPeople(suggestion)` first (`A.need`); `v.journeyDraft` does that itself. */
import './ui.ts';
import { A, st, u, v } from './core.ts';
import { api, enc } from './store.ts';
import { townOf } from './places.ts';
import { looksLikeStreetAddress } from './story-api.ts';
import type { JourneyMeans, JourneyRecord, JourneyRole } from './journeys-api.ts';
import type { FormError } from './ui.ts';
import type { PersonLine, StoreError, Suggestion, SuggestionSource } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** A proposed journey as a journey (from → to, who, when, how, the stops, what the source says): fills the box; leaves it empty when the suggestion carries none. */
    journeyDraft(suggestion: { id?: string; kind?: string; status?: string; proposed?: Record<string, unknown> }, box: HTMLElement): void;
  }
}

const esc = u.esc;
function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
function str(x: unknown): string { return typeof x === 'string' ? x : typeof x === 'number' ? String(x) : ''; }
/* a place of a proposal: the name, or {place, cc, rg} */
function placeStr(x: unknown): string { return isRecord(x) ? str(x.place) : str(x); }

/** Said at every place field, and when the API refuses a place as a street address. */
export const TOWN_ONLY = 'Town or city only. Please do not enter street addresses.';
/** How someone travelled, as a form offers it: the API's `means` and plain words. '' is "not known" (sent as `unknown`). */
export const MEANS_OPTIONS: readonly (readonly [string, string])[] = [['', 'Not known'], ['road', 'By car, bus or coach'], ['rail', 'By train'], ['ship', 'By ship'], ['air', 'By plane'], ['foot', 'On foot'], ['river', 'By river boat'], ['wagon', 'By wagon']];
const MEANS_WORD: Record<string, string> = { road: 'By road', rail: 'By train', ship: 'By ship', air: 'By plane', foot: 'On foot', river: 'By river boat', wagon: 'By wagon' };
function isMeans(s: string): s is JourneyMeans { return s === 'ship' || s === 'wagon' || s === 'rail' || s === 'road' || s === 'air' || s === 'foot' || s === 'river' || s === 'unknown'; }

/* ---------- what is sent ---------- */

/** A place as a journey takes it: the name, or `{place, cc, rg}` with the modern country and region for the map
    (placefield.ts, `placeSend`). The API keeps the codes beside the proposal (`proposed.places`, by name). */
export type JourneyPlaceInput = string | { place: string; cc?: string; rg?: string };
/** What a form knows of a journey; `journeyRecord` makes the written form the API checks out of it. */
export interface JourneyFields {
  title: string;
  /** relocation for a member's own move; other for a journey read out of a source (an administrator sets the kind) */
  kind: 'relocation' | 'other';
  from: JourneyPlaceInput;
  to: JourneyPlaceInput;
  depart: string;
  arrive: string;
  /** '' when not known */
  means: string;
  vessel: string;
  /** what happened, as the source or the traveller tells it */
  summary: string;
  stops: { place: JourneyPlaceInput; date: string }[];
  /** the travellers, the first one first */
  people: string[];
}
/** The one written form of a journey, exactly as `validateJourney` reads it: every field present, nothing it would refuse. */
export function journeyRecord(f: JourneyFields): JourneyRecord {
  const role: JourneyRole = 'traveller';
  return {
    title: f.title, kind: f.kind, from: f.from, to: f.to, depart: f.depart, arrive: f.arrive,
    means: isMeans(f.means) ? f.means : 'unknown', vessel: f.vessel, route: '', summary: f.summary, grade: 'unknown', evidence: '',
    /* a stop carries its codes in itself: {place, cc, rg, date, note} */
    stops: f.stops.map((s) => (typeof s.place === 'string' ? { place: s.place, date: s.date, note: '' } : { ...s.place, date: s.date, note: '' })),
    people: f.people.map((id) => ({ id, role, age: '', note: '' })),
    src: [], media: [], places_to_visit: [], stories: [],
  };
}
/** "Tobias Linden and 3 others travel from Bremerhaven to Castle Point": the title a proposed journey is filed under until an administrator gives it a better one. */
export function journeyTitle(names: string[], from: string, to: string, verb: [one: string, many: string]): string {
  const town = (s: string): string => townOf(s);
  const who = names.length ? names[0] + (names.length === 2 ? ' and ' + names[1] : names.length > 2 ? ' and ' + (names.length - 1) + ' others' : '') : 'A journey';
  const v2 = names.length > 1 ? verb[1] : verb[0];
  return (who + ' ' + (from && to ? v2 + ' from ' + town(from) + ' to ' + town(to) : from ? v2 + ' from ' + town(from) : v2 + ' to ' + town(to))).slice(0, 200);
}

export interface ProposalBase {
  personId: string | null;
  summary: string;
  details?: string;
  sources: SuggestionSource[];
  /** upload ids, in page order */
  attachments?: string[];
}
/** `fact: {type, …}` of a proposal: the written form of one structured record (docs/spec.md, the table of types). */
export type FactDraft =
  | { type: 'occupation'; person: string; title: string; organization?: string; place?: string; cc?: string; rg?: string; from?: string; to?: string; note?: string }
  | { type: 'name'; person: string; kind: string; full: string; from_year?: number }
  | { type: 'alternate'; subject: string; field: string; value: string; note?: string };

export const proposeApi = {
  /** `POST /api/suggestions {kind: "journey", …, journey}` → the suggestion, waiting for an administrator */
  journey: (b: ProposalBase, journey: JourneyRecord): Promise<Suggestion> =>
    api<{ suggestion: Suggestion }>('POST', '/api/suggestions', Object.assign({ kind: 'journey', journey }, b)).then((j) => j.suggestion),
  /** `POST /api/suggestions {kind: "fact", …, fact: {type, …}}` */
  fact: (b: ProposalBase, fact: FactDraft): Promise<Suggestion> =>
    api<{ suggestion: Suggestion }>('POST', '/api/suggestions', Object.assign({ kind: 'fact', fact }, b)).then((j) => j.suggestion),
  /** `POST /api/suggestions/{id}/withdraw`: the sender takes back one of their own that still waits. It is closed as
      rejected with the note WITHDRAWN. `404 not_found` (not the caller's), `409 already_decided`. */
  withdraw: (id: string): Promise<Suggestion> =>
    api<{ suggestion: Suggestion }>('POST', '/api/suggestions/' + enc(id) + '/withdraw').then((j) => j.suggestion),
};
/** The country and region the API kept beside a proposed journey for one of its places (`proposed.places`, by the
    name as written); null when it kept none. */
export function placeHintOf(s: { proposed?: Record<string, unknown> } | null | undefined, name: string): { cc: string; rg: string } | null {
  const all = s && s.proposed ? s.proposed.places : null, h = isRecord(all) ? all[name] : null;
  return isRecord(h) && typeof h.cc === 'string' ? { cc: h.cc, rg: typeof h.rg === 'string' ? h.rg : '' } : null;
}
/** The note the API closes a withdrawn suggestion with (services/api/src/core/suggestions.ts, WITHDRAWN_NOTE). */
export const WITHDRAWN = 'Withdrawn by its sender.';
/** A suggestion its sender took back: it is not listed among what they sent. */
export function isWithdrawn(s: { status?: string; note?: string }): boolean { return s.status === 'rejected' && s.note === WITHDRAWN; }

/* ---------- what the API refuses, said at the field it is about ---------- */

/** The ids of a journey form's controls, for placing a refusal. */
export interface JourneyFieldIds { from: string; to: string; depart?: string; arrive?: string; vessel?: string; stops?: string; people: string; says?: string }
/** A refusal of a proposed journey as a form error: the API's own message, at the field it names ('' for the top of the form). */
export function journeyRefusal(e: StoreError, ids: JourneyFieldIds): FormError {
  const m = e.message || 'The journey could not be sent. Try again.';
  if (e.code === 'branch_closed') return { id: ids.people, msg: m };
  if (e.code !== 'invalid_journey') return { id: '', msg: m };
  const street = /street address/i.test(m);
  if (/^from\b/i.test(m)) return { id: ids.from, msg: street ? TOWN_ONLY : m };
  if (/^to\b/i.test(m)) return { id: ids.to, msg: street ? TOWN_ONLY : m };
  if (/^(a stop|every stop|stops)\b/i.test(m)) return { id: ids.stops || '', msg: street ? 'A stop: ' + TOWN_ONLY : m };
  if (/^(people|role|a traveller|person)\b/i.test(m)) return { id: ids.people, msg: m.replace(/^people:\s*/i, '') };
  if (/^depart\b/i.test(m)) return { id: ids.depart || '', msg: m };
  if (/^arrive\b/i.test(m)) return { id: ids.arrive || '', msg: m };
  if (/^vessel\b/i.test(m)) return { id: ids.vessel || '', msg: m };
  if (/^summary\b/i.test(m)) return { id: ids.says || '', msg: m };
  if (/needs at least where it started/i.test(m)) return { id: ids.from, msg: 'Say where the journey started or where it ended.' };
  return { id: '', msg: m };
}
/** A place as a form takes it: plain text of at most 240 characters, a town at most. Pushes what is wrong onto `errs`. */
export function townIn(id: string, what: string, errs: FormError[]): string {
  const s = u.val(id);
  if (s.length > 240) errs.push({ id, msg: what + ' can be at most 240 characters.' });
  else if (/[<>]/.test(s)) errs.push({ id, msg: what + ' must be plain text: leave out < and >.' });
  else if (s && looksLikeStreetAddress(s)) errs.push({ id, msg: TOWN_ONLY });
  return s;
}
/** A line of plain text of a form (a date as written, a ship's name). */
export function plainIn(id: string, what: string, max: number, errs: FormError[]): string {
  const s = u.val(id);
  if (s.length > max) errs.push({ id, msg: what + ' can be at most ' + max + ' characters (it has ' + s.length + ').' });
  else if (/[<>]/.test(s)) errs.push({ id, msg: what + ' must be plain text: leave out < and >.' });
  return s;
}

/* ---------- several people, chosen one after another ---------- */

export interface PeopleList {
  get(): PersonLine[];
  set(list: PersonLine[]): void;
  /** somebody has been added or removed since `set` */
  touched(): boolean;
  input: HTMLInputElement;
}
/** A picker that adds each person found to a list under it (with "Remove" beside each). `box` gets the picker
    and the list; `id` is the picker's own id, where an error is shown. `skip`: someone who is counted already. */
export function peopleList(box: HTMLElement, o: { id: string; label: string; hint?: string; optional?: boolean; value?: PersonLine[]; skip?: string; onChange?: () => void }): PeopleList {
  let chosen: PersonLine[] = (o.value || []).slice(), touched = false;
  box.innerHTML = '<div id="' + o.id + '-pick"></div><ul class="story-people" id="' + o.id + '-list" aria-label="' + esc(o.label) + ': chosen so far"></ul>';
  const list = u.el(o.id + '-list');
  function draw(): void {
    list.innerHTML = chosen.map((x) => '<li><span class="chip ' + u.sideClass(x) + '">' + u.avatar(x) + '<span class="chip-t"><span class="chip-n">' + esc(x.name) + '</span><span class="chip-y">' + esc(u.when(x) || x.rel || '') + '</span></span></span><button type="button" class="btn quiet small" data-rm="' + esc(x.id) + '">Remove<span class="sr"> ' + esc(x.name) + '</span></button></li>').join('');
    list.hidden = !chosen.length;
  }
  const pk = u.picker(u.el(o.id + '-pick'), {
    id: o.id, label: o.label, optional: o.optional, hint: o.hint, placeholder: 'Type a name',
    onChange: (x) => {
      if (!x) return;
      if (x.id !== o.skip && !chosen.some((c) => c.id === x.id)) { chosen.push(x); touched = true; }
      pk.set(null); draw(); pk.input.focus();
      if (o.onChange) o.onChange();
    },
  });
  list.addEventListener('click', (ev) => { const b = u.hit(ev, '[data-rm]'); if (!b) return; chosen = chosen.filter((c) => c.id !== b.dataset.rm); touched = true; draw(); pk.input.focus(); if (o.onChange) o.onChange(); });
  draw();
  return { get: () => chosen.slice(), set: (l) => { chosen = l.slice(); touched = false; draw(); }, touched: () => touched, input: pk.input };
}

/* ---------- a proposal, read back ---------- */

interface DraftStop { place: string; date: string; note: string }
interface DraftJourney { id: string; title: string; from: string; to: string; depart: string; arrive: string; means: string; vessel: string; route: string; summary: string; stops: DraftStop[]; people: { id: string; role: string; age: string }[] }
/** The journey a suggestion proposes (`proposed.journey`, as the API stored it); null when it carries none. */
export function journeyDraftOf(s: { kind?: string; proposed?: Record<string, unknown> } | null | undefined): DraftJourney | null {
  const j = s && s.kind === 'journey' && s.proposed ? s.proposed.journey : null;
  if (!isRecord(j)) return null;
  return {
    id: str(j.id), title: str(j.title), from: str(j.from), to: str(j.to), depart: str(j.depart), arrive: str(j.arrive), means: str(j.means), vessel: str(j.vessel), route: str(j.route), summary: str(j.summary),
    stops: Array.isArray(j.stops) ? j.stops.filter(isRecord).map((x) => ({ place: str(x.place), date: str(x.date), note: str(x.note) })).filter((x) => x.place) : [],
    people: Array.isArray(j.people) ? j.people.filter(isRecord).map((x) => ({ id: str(x.id), role: str(x.role), age: str(x.age) })).filter((x) => x.id) : [],
  };
}
/** The structured record a suggestion proposes (`proposed.fact`); null when it carries none. */
export function factDraftOf(s: { kind?: string; proposed?: Record<string, unknown> } | null | undefined): Record<string, unknown> | null {
  const f = s && s.kind === 'fact' && s.proposed ? s.proposed.fact : null;
  return isRecord(f) && typeof f.type === 'string' ? f : null;
}
/** Everyone a proposed journey or fact names, by id: whom a page asks for before it draws one. */
export function draftPeople(s: { kind?: string; proposed?: Record<string, unknown> } | null | undefined): string[] {
  const j = journeyDraftOf(s), f = factDraftOf(s);
  return [...(j ? j.people.map((p) => p.id) : []), ...(f ? [str(f.person) || str(f.subject)] : [])].filter(Boolean);
}
function personName(id: string): string { const p = st.P[id]; return p ? '<a href="#p-' + esc(id) + '">' + esc(p.name) + '</a>' : esc(id); }
const ROLE_WORD: Record<string, string> = { head: 'head of the party', 'born-on-the-way': 'born on the way', 'died-on-the-way': 'died on the way', crew: 'crew' };
/** "Corbin, Kentucky → Millbrook, Ohio", or the one end that is known. */
export function endsOf(j: { from: string; to: string }): string { return j.from && j.to ? j.from + ' → ' + j.to : j.from ? 'From ' + j.from : j.to ? 'To ' + j.to : 'A journey'; }
/** When a proposed journey was made, in words: "Left 12 Apr 1923, arrived 23 Apr 1923"; '' when no date was given. */
export function whenOf(j: { depart: string; arrive: string }): string { return [j.depart ? 'Left ' + j.depart : '', j.arrive ? (j.depart ? 'arrived ' : 'Arrived ') + j.arrive : ''].filter(Boolean).join(', '); }
/** How, in words: "By ship (SS Halden)"; '' when the means is not known and no vessel is named. */
export function howOf(j: { means: string; vessel: string }): string { return MEANS_WORD[j.means] ? MEANS_WORD[j.means] + (j.vessel ? ' (' + j.vessel + ')' : '') : j.vessel; }

/** A proposed journey as a journey. `status` approved: the journey is in the record under `id`, and is linked. */
export function journeyDraftHtml(s: { kind?: string; status?: string; proposed?: Record<string, unknown> }): string {
  const j = journeyDraftOf(s);
  if (!j) return '';
  const rows: [string, string][] = [];
  rows.push(['Who travelled', j.people.length ? j.people.map((p) => personName(p.id) + ([ROLE_WORD[p.role] || '', p.age ? 'aged ' + esc(p.age) : ''].filter(Boolean).length ? ' <span class="note">(' + [ROLE_WORD[p.role] || '', p.age ? 'aged ' + esc(p.age) : ''].filter(Boolean).join(', ') + ')</span>' : '')).join(', ') : '<span class="note">Nobody named</span>']);
  rows.push(['When', whenOf(j) ? esc(whenOf(j)) : '<span class="note">No date given</span>']);
  if (howOf(j)) rows.push(['How', esc(howOf(j))]);
  if (j.stops.length) rows.push([j.stops.length === 1 ? 'Stop on the way' : 'Stops on the way', '<ol class="jd-stops">' + j.stops.map((x) => '<li>' + esc(x.place) + (x.date ? ' <span class="note">' + esc(x.date) + '</span>' : '') + (x.note ? ' <span class="note">' + esc(x.note) + '</span>' : '') + '</li>').join('') + '</ol>']);
  if (j.route) rows.push(['Route', esc(j.route)]);
  if (j.summary) rows.push(['What the source says', esc(j.summary)]);
  const live = s.status === 'approved' && j.id;
  return '<div class="jd"><p class="jd-ends">' + (live ? '<a href="#journey-' + esc(encodeURIComponent(j.id)) + '">' + esc(endsOf(j)) + '</a>' : '<b>' + esc(endsOf(j)) + '</b>') + '</p>' + (j.title ? '<p class="note jd-title">' + esc(j.title) + '</p>' : '') +
    '<dl class="facts small jd-facts">' + rows.map((r) => '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>').join('') + '</dl>' + (live ? '<p class="note">It is in the record now: <a href="#journey-' + esc(encodeURIComponent(j.id)) + '">see the journey</a>.</p>' : '') + '</div>';
}
v.journeyDraft = (s, box) => { const draw = (): void => { box.innerHTML = journeyDraftHtml(s); }; A.need(draftPeople(s)).then(draw, draw); };

/** The fields of a fact a form may ask for, in plain words. */
export const ALT_FIELDS: readonly (readonly [string, string])[] = [['birth_date', 'When they were born'], ['birth_place', 'Where they were born'], ['death_date', 'When they died'], ['death_place', 'Where they died'], ['name', 'Their name']];
export const NAME_KINDS: readonly (readonly [string, string])[] = [['spelling', 'A spelling in a record'], ['birth', 'Name at birth'], ['married', 'Married name'], ['nickname', 'Nickname'], ['alias', 'Another name they went by']];
const FACT_WORD: Record<string, string> = { occupation: 'Work', milestone: 'A milestone', service: 'Military service', 'service-battle': 'A battle', name: 'Another name', enslaved: 'A record of an enslaved person', alternate: 'Another record says otherwise', association: 'A tie to another person' };
/** A proposed fact in plain words; anything this page does not know by name is listed field by field. */
export function factDraftHtml(s: { kind?: string; proposed?: Record<string, unknown> }): string {
  const f = factDraftOf(s);
  if (!f) return '';
  const type = str(f.type), who = str(f.person) || str(f.subject), rows: [string, string][] = [];
  if (who) rows.push(['About', personName(who)]);
  if (type === 'occupation') {
    rows.push(['Work', esc(str(f.title))]);
    if (str(f.organization)) rows.push(['For', esc(str(f.organization))]);
    if (placeStr(f.place)) rows.push(['Where', esc(placeStr(f.place))]);
    if (str(f.from) || str(f.to)) rows.push(['When', esc([str(f.from) ? 'from ' + str(f.from) : '', str(f.to) ? 'until ' + str(f.to) : ''].filter(Boolean).join(' '))]);
    if (str(f.note)) rows.push(['Note', esc(str(f.note))]);
  } else if (type === 'name') {
    rows.push(['Name', esc(str(f.full))]);
    const k = NAME_KINDS.find((x) => x[0] === str(f.kind)); if (k) rows.push(['What kind', esc(k[1])]);
    if (str(f.from_year)) rows.push(['Used from', esc(str(f.from_year))]);
  } else if (type === 'alternate') {
    const k = ALT_FIELDS.find((x) => x[0] === str(f.field));
    rows.push(['The fact', esc(k ? k[1] : str(f.field))], ['The other record says', esc(str(f.value))]);
    if (str(f.note)) rows.push(['Note', esc(str(f.note))]);
  } else Object.keys(f).forEach((k) => { if (k !== 'type' && k !== 'person' && k !== 'subject' && (typeof f[k] === 'string' || typeof f[k] === 'number') && f[k] !== '') rows.push([esc(k.replace(/[_-]+/g, ' ')), esc(str(f[k]))]); });
  return '<div class="jd"><p class="jd-ends"><b>' + esc(FACT_WORD[type] || 'A record') + '</b></p><dl class="facts small jd-facts">' + rows.map((r) => '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>').join('') + '</dl></div>';
}
