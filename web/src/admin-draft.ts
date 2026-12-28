/* Api mode, admins only: a proposed journey, fact or chapter as an administrator changes it before approving.

   The decision route publishes the administrator's version instead of the proposal when the approval carries one
   (`POST /api/admin/suggestions/{id}/decision` with `journey`, `fact` or `story`: adminApi.decideEdited). The
   review card (admin.ts) draws one of these forms into a box and reads it when "Approve" is pressed:

     journey   every field of the written journey: title, kind, the two ends, dates, how, the stops, who travelled
     fact      the fields the proposal carries, and the others its kind of record has
     story     the title, the line under it and, when the body is paragraphs and headings only, the text, in the
               notation of the "Write a story" page (stories.ts keeps that page's form to itself, so a body with
               pictures, quotes, maps or cards is published as it was sent)

   What the forms do not show of a proposal (ids, pictures, sources by number, place hints) travels unchanged. */
import './ui.ts';
import { u, v } from './core.ts';
import { named, personName } from './admin-names.ts';
import { DRAFT_LIMITS, draftOf } from './stories-api.ts';
import type { StoryBlock } from './stories-api.ts';
import { ALT_FIELDS, MEANS_OPTIONS, NAME_KINDS, TOWN_ONLY, journeyRefusal, placeHintOf } from './propose.ts';
import { dateControl, dateField, dateWire } from './datefield.ts';
import type { DateControl } from './datefield.ts';
import { placeField, placeWire } from './placefield.ts';
import type { PlaceControl, PlaceValue } from './placefield.ts';
import type { JourneyKind, JourneyMeans, JourneyRecord, JourneyRole } from './journeys-api.ts';
import type { FactEdit, StoryEdit } from './admin-api.ts';
import type { FormError, Picker, PickerOptions } from './ui.ts';
import type { StoreError } from './types.ts';

const esc = u.esc, field = u.field, val = u.val;
type Options = readonly (readonly [string, string])[];

export type EditKind = 'story' | 'journey' | 'fact';
/** What an approval sends in place of the proposal: one of the three. */
export interface DraftEdit { story?: StoryEdit; journey?: JourneyRecord; fact?: FactEdit }
export interface DraftEditor {
  kind: EditKind;
  /** The form as it stands, as the decision carries it, and what is wrong with it. */
  read(): { edit: DraftEdit; errors: FormError[] };
  /** A refusal of the API (`invalid_story`, `invalid_journey`, `invalid_fact`), at the field it names ('' for the top of the form). */
  refusal(e: StoreError): FormError;
}
/** The suggestion a form is made for: only its kind and what it proposes are read. */
interface Proposal { kind?: string; proposed?: Record<string, unknown> }
/** How a form finds a person (the review card passes its own picker, which also works before the record is in memory). */
type PickerMaker = (box: HTMLElement, o: PickerOptions) => Picker;

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
function str(x: unknown): string { return typeof x === 'string' ? x : typeof x === 'number' ? String(x) : ''; }
function strings(x: unknown): string[] { return Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string' && y !== '') : []; }
function numbers(x: unknown): number[] { return Array.isArray(x) ? x.filter((y): y is number => typeof y === 'number' && Number.isInteger(y)) : []; }
function withCurrent(options: Options, value: string): Options { return !value || options.some((o) => o[0] === value) ? options : options.concat([[value, value]]); }
function tidy(s: string): string { return s.replace(/\r\n?/g, '\n').trim(); }
/* what a date or a place was opened as, and what the control writes: the same text (apart from spacing) is the stored text itself */
function sameText(a: string, b: string): boolean { return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim(); }
function samePlace(a: PlaceValue, b: PlaceValue): boolean { return sameText(a.text, b.text) && a.cc === b.cc && a.rg === b.rg; }
function rowNumbers(box: ParentNode, selector: string): string[] { return Array.from(box.querySelectorAll<HTMLElement>(selector)).map((r) => r.dataset.i || ''); }

/** Which of the three forms a suggestion can be edited with; null when it carries nothing of the kind. */
export function editKindOf(s: Proposal): EditKind | null {
  const p = s.proposed || {};
  /* (only a draft sent as blocks: one in the document form is read as it will show, and changed on the site once it is up) */
  if (s.kind === 'story' && isRecord(p.story) && Array.isArray(p.story.body) && draftOf(s)) return 'story';
  if (s.kind === 'journey' && isRecord(p.journey)) return 'journey';
  if (s.kind === 'fact' && isRecord(p.fact) && typeof p.fact.type === 'string') return 'fact';
  return null;
}
/** Draws the form for what `s` proposes into `box`; `sid` makes its ids unique on the page. */
export function draftEditor(box: HTMLElement, s: Proposal, sid: string, picker: PickerMaker): DraftEditor | null {
  const kind = editKindOf(s), id = (k: string): string => 'de-' + sid + '-' + k;
  return kind === 'journey' ? journeyEditor(box, s, id, picker) : kind === 'fact' ? factEditor(box, s, id) : kind === 'story' ? storyEditor(box, s, id) : null;
}

/* ====================================================================================================
   A journey
   ==================================================================================================== */
const KINDS: readonly (readonly [JourneyKind, string])[] = [['emigration', 'Emigration'], ['migration', 'Migration'], ['relocation', 'A move of home'], ['voyage', 'Voyage'], ['military', 'Military movement'], ['return', 'Return'], ['other', 'Another journey']];
const ROLES: readonly (readonly [JourneyRole, string])[] = [['traveller', 'Traveller'], ['head', 'Head of the party'], ['born-on-the-way', 'Born on the way'], ['died-on-the-way', 'Died on the way'], ['crew', 'Crew']];
const GRADES: Options = [['unknown', 'Not graded'], ['confirmed', 'Confirmed'], ['probable', 'Probable'], ['lead', 'Lead only'], ['rejected', 'Rejected']];
const MEANS: readonly JourneyMeans[] = ['ship', 'wagon', 'rail', 'road', 'air', 'foot', 'river', 'unknown'];
function kindOf(s: string): JourneyKind { const k = KINDS.find((x) => x[0] === s); return k ? k[0] : 'other'; }
function roleOf(s: string): JourneyRole { const r = ROLES.find((x) => x[0] === s); return r ? r[0] : 'traveller'; }
function meansOf(s: string): JourneyMeans { return MEANS.find((m) => m === s) || 'unknown'; }
interface Traveller { id: string; role: JourneyRole; age: string; note: string }

function journeyEditor(box: HTMLElement, s: Proposal, id: (k: string) => string, picker: PickerMaker): DraftEditor {
  const p = s.proposed || {}, j = isRecord(p.journey) ? p.journey : {}, hints = isRecord(p.places) ? p.places : {};
  const placeOf = (x: unknown): string => (isRecord(x) ? str(x.place) || str(x.name) : str(x));
  /* the country and region the proposal kept for an end: on the end itself, else in `places` by its name */
  const codesOf = (x: unknown, name: string): { cc: string; rg: string } => {
    if (isRecord(x) && typeof x.cc === 'string' && x.cc) return { cc: x.cc, rg: str(x.rg) };
    return placeHintOf(s, name) || { cc: '', rg: '' };
  };
  const was = { from: placeOf(j.from), to: placeOf(j.to), fromCodes: codesOf(j.from, placeOf(j.from)), toCodes: codesOf(j.to, placeOf(j.to)) };
  let people: Traveller[] = (Array.isArray(j.people) ? j.people : []).filter(isRecord).map((x) => ({ id: str(x.id), role: roleOf(str(x.role)), age: str(x.age), note: str(x.note) })).filter((x) => x.id);
  let n = 0;
  /* the names of travellers added in the form; the others were asked for before the form was opened (admin-names.ts) */
  const added = new Map<string, string>();
  const name = (pid: string): string => added.get(pid) || personName(pid);
  box.innerHTML = '<fieldset class="group de"><legend>The journey, as it will be written</legend>' +
    '<p class="hint">Change what should read differently; the rest is written as it was sent. Places are towns or cities, never street addresses.</p>' +
    field({ id: id('title'), label: 'Title', required: true, value: str(j.title), hint: 'What the journey is filed under: who went from where to where.', attrs: ' maxlength="200"' }) +
    '<div class="two">' + field({ id: id('kind'), label: 'Kind of journey', options: KINDS, value: kindOf(str(j.kind)) }) + field({ id: id('grade'), label: 'How sure the record is', options: withCurrent(GRADES, str(j.grade)), value: str(j.grade) || 'unknown' }) + '</div>' +
    placeField(id('from'), 'From', { value: was.from, cc: was.fromCodes.cc, rg: was.fromCodes.rg, hint: 'The town or city the journey started from. At least one of From and To is needed.' }) +
    placeField(id('to'), 'To', { value: was.to, cc: was.toCodes.cc, rg: was.toCodes.rg, hint: 'The town or city it ended at.' }) +
    dateField(id('depart'), 'Left', false, str(j.depart), { sure: true }) + dateField(id('arrive'), 'Arrived', false, str(j.arrive), { sure: true }) +
    '<div class="two">' + field({ id: id('means'), label: 'How they travelled', options: MEANS_OPTIONS, value: meansOf(str(j.means)) === 'unknown' ? '' : meansOf(str(j.means)) }) + field({ id: id('vessel'), label: 'Name of the ship or train', optional: true, value: str(j.vessel), attrs: ' maxlength="120" autocomplete="off"' }) + '</div>' +
    '<div class="de-rows"><p class="rowset-h" id="' + id('stops-h') + '">Stops on the way</p><div id="' + id('stops') + '" role="group" aria-labelledby="' + id('stops-h') + '"></div><p class="field-err" id="' + id('stops') + '-err" hidden></p><button type="button" class="btn quiet small" id="' + id('stop-add') + '">Add a stop</button></div>' +
    '<div class="de-rows"><p class="rowset-h" id="' + id('people-h') + '">Who travelled</p><ul class="de-people" id="' + id('people') + '" aria-labelledby="' + id('people-h') + '"></ul><div class="field" id="' + id('who') + '-box"></div></div>' +
    field({ id: id('route'), label: 'The way taken', optional: true, textarea: true, rows: 2, value: str(j.route), attrs: ' maxlength="600"' }) +
    field({ id: id('summary'), label: 'What happened, as the source tells it', optional: true, textarea: true, rows: 3, value: str(j.summary), attrs: ' maxlength="3000"' }) +
    field({ id: id('evidence'), label: 'Evidence', optional: true, textarea: true, rows: 2, value: str(j.evidence), hint: 'Why the record says this journey was made. Members see it with the journey.', attrs: ' maxlength="3000"' }) + '</fieldset>';
  const stopsBox = u.el(id('stops')), list = u.el(id('people'));
  const stopCtl: Record<string, { at: PlaceControl; on: DateControl; was: { place: string; date: string }; open: PlaceValue }> = {};
  function stopRow(place: string, date: string, note: string, codes?: { cc: string; rg: string }): void {
    const i = String(++n), row = document.createElement('div');
    row.className = 'rowset de-stop'; row.dataset.i = i;
    row.innerHTML = placeField(id('sp' + i), 'Stop', { required: true, value: place, cc: codes && codes.cc, rg: codes && codes.rg, hint: 'The town or city. Please do not enter a street address.' }) + dateField(id('sd' + i), 'Date there', false, date, { sure: true }) +
      field({ id: id('sn' + i), label: 'Note', optional: true, value: note, attrs: ' maxlength="300" autocomplete="off"' }) + '<button type="button" class="btn quiet small rm">Remove this stop</button>';
    row.querySelector('.rm')?.addEventListener('click', () => { delete stopCtl[i]; row.remove(); u.el(id('stop-add')).focus(); });
    stopsBox.appendChild(row);
    dateWire(id('sd' + i));
    const at = placeWire(id('sp' + i));
    stopCtl[i] = { at, on: dateControl(id('sd' + i)), was: { place, date }, open: at.read() };
  }
  (Array.isArray(j.stops) ? j.stops : []).filter(isRecord).forEach((x) => { const name = placeOf(x.place) || str(x.name); stopRow(name, str(x.date), str(x.note), codesOf(x.place, name)); });
  u.el(id('stop-add')).addEventListener('click', () => { stopRow('', '', ''); u.el(id('sp' + n)).focus(); });
  /* the two ends and their dates */
  dateWire(id('depart')); dateWire(id('arrive'));
  const fromAt = placeWire(id('from')), toAt = placeWire(id('to')), departOn = dateControl(id('depart')), arriveOn = dateControl(id('arrive')), opened = { from: fromAt.read(), to: toAt.read() };
  /* the travellers as the rows hold them now (role, age and note are typed into the rows) */
  function keep(): void { people = people.map((t, i) => ({ id: t.id, role: roleOf(val(id('pr' + i))), age: val(id('pa' + i)), note: val(id('pn' + i)) })); }
  function drawPeople(): void {
    list.innerHTML = people.map((t, i) => '<li><p class="de-who"><b>' + esc(name(t.id)) + '</b></p>' +
      field({ id: id('pr' + i), label: 'Travelled as', options: ROLES, value: t.role }) + field({ id: id('pa' + i), label: 'Age', optional: true, value: t.age, attrs: ' maxlength="120" autocomplete="off"' }) + field({ id: id('pn' + i), label: 'Note', optional: true, value: t.note, attrs: ' maxlength="300" autocomplete="off"' }) +
      '<button type="button" class="btn quiet small" data-rm="' + i + '">Remove<span class="sr"> ' + esc(name(t.id)) + ' from the travellers</span></button></li>').join('');
    list.hidden = !people.length;
  }
  const who: Picker = picker(u.el(id('who') + '-box'), {
    id: id('who'), label: 'Add a traveller', optional: true, hint: 'Find them by name. Everyone who travelled has to be in the family record.',
    onChange: (x) => {
      if (!x) return;
      keep();
      added.set(x.id, x.name);
      if (!people.some((t) => t.id === x.id)) people.push({ id: x.id, role: 'traveller', age: '', note: '' });
      who.set(null); drawPeople(); who.input.focus();
    },
  });
  list.addEventListener('click', (e) => { const b = u.hit(e, '[data-rm]'); if (!b) return; keep(); people.splice(Number(b.dataset.rm), 1); drawPeople(); who.input.focus(); });
  drawPeople();

  /* a place the form did not change keeps what the proposal said of where it is (country, region, coordinates); a place that
     was changed carries the country and region the control gives it */
  function end(ctl: PlaceControl, before: string, open: PlaceValue, errors: FormError[], what: string): JourneyRecord['from'] {
    const v = ctl.check(errors, { what, maxLen: 240, original: before });
    if (!v.text) return '';
    if (!samePlace(v, open)) return v.cc ? (v.rg ? { place: v.text, cc: v.cc, rg: v.rg } : { place: v.text, cc: v.cc }) : v.text;
    return kept(tidy(before));
  }
  function kept(now: string): JourneyRecord['from'] {
    const h = now ? hints[now] : undefined;
    if (!isRecord(h)) return now;
    const out: { place: string; cc?: string; rg?: string; lat?: number; lon?: number } = { place: now };
    if (typeof h.cc === 'string') out.cc = h.cc;
    if (typeof h.rg === 'string') out.rg = h.rg;
    if (typeof h.lat === 'number' && typeof h.lon === 'number') { out.lat = h.lat; out.lon = h.lon; }
    return out;
  }
  function plain(k: string, what: string, max: number, errors: FormError[]): string {
    const x = tidy(val(id(k)));
    if (x.length > max) errors.push({ id: id(k), msg: what + ' can be at most ' + max + ' characters (it has ' + x.length + ').' });
    else if (/[<>]/.test(x)) errors.push({ id: id(k), msg: what + ' must be plain text: leave out < and >.' });
    return x;
  }
  /* a date as the control writes it; one left alone is the stored text */
  function dated(ctl: DateControl, stored: string, what: string, errors: FormError[]): string {
    const t = ctl.check(errors, { what, maxLen: 160, original: stored });
    return sameText(t, stored) ? tidy(stored) : t;
  }
  return {
    kind: 'journey',
    read: () => {
      const errors: FormError[] = [];
      keep();
      const title = plain('title', 'The title', 200, errors), from = end(fromAt, was.from, opened.from, errors, 'where the journey started'), to = end(toAt, was.to, opened.to, errors, 'where it ended');
      if (title.length < 3) errors.push({ id: id('title'), msg: 'Give the journey a title of at least three letters.' });
      if (!from && !to && !errors.some((x) => x.id === id('from') || x.id === id('to'))) errors.push({ id: fromAt.focusId(), msg: 'Say where the journey started or where it ended: the town or city.' });
      const stops = rowNumbers(stopsBox, '.de-stop').map((i) => {
        const c = stopCtl[i], place = c.at.check(errors, { what: 'the stop', maxLen: 240, original: c.was.place });
        return { place: samePlace(place, c.open) ? tidy(c.was.place) : place.text, date: dated(c.on, c.was.date, 'the date there', errors), note: val(id('sn' + i)), i, c };
      }).filter((x) => x.place || x.date || x.note);
      stops.forEach((x) => {
        if (!x.place) { if (!errors.some((e) => e.id === id('sp' + x.i) || e.id === x.c.at.focusId())) errors.push({ id: x.c.at.focusId(), msg: 'Name the stop, or remove this row.' }); }
        else if (/[<>]/.test(x.note)) errors.push({ id: id('sn' + x.i), msg: 'A note must be plain text: leave out < and >.' });
      });
      if (!people.length) errors.push({ id: id('who'), msg: 'Say who travelled: at least one person in the family record.' });
      const journey: JourneyRecord = {
        title, kind: kindOf(val(id('kind'))), from, to, depart: dated(departOn, str(j.depart), 'the date of leaving', errors), arrive: dated(arriveOn, str(j.arrive), 'the date of arriving', errors),
        means: meansOf(val(id('means'))), vessel: plain('vessel', 'The name', 120, errors), route: plain('route', 'The way taken', 600, errors), summary: plain('summary', 'What happened', 3000, errors),
        grade: val(id('grade')) || 'unknown', evidence: plain('evidence', 'The evidence', 3000, errors),
        stops: stops.map((x) => ({ place: x.place, date: x.date, note: x.note })), people: people.map((t) => ({ id: t.id, role: t.role, age: t.age, note: t.note })),
        src: numbers(j.src), media: strings(j.media), places_to_visit: strings(j.places_to_visit), stories: strings(j.stories),
      };
      if (str(j.id)) journey.id = str(j.id);
      if (str(j.event)) journey.event = str(j.event);
      return { edit: { journey }, errors };
    },
    refusal: (e) => {
      const m = e.message || '';
      if (/^title\b/i.test(m)) return { id: id('title'), msg: m };
      if (/^route\b/i.test(m)) return { id: id('route'), msg: m };
      if (/^evidence\b/i.test(m)) return { id: id('evidence'), msg: m };
      return journeyRefusal(e, { from: fromAt.focusId(), to: toAt.focusId(), depart: departOn.focusId(), arrive: arriveOn.focusId(), vessel: id('vessel'), stops: id('stops'), people: id('who'), says: id('summary') });
    },
  };
}

/* ====================================================================================================
   A fact: one structured record
   ==================================================================================================== */
interface FactField { f: string; label: string; long?: boolean; int?: boolean; options?: Options; hint?: string; /** other names the API reads the same field under */ also?: readonly string[] }
const FACT_GRADES: Options = [['unknown', 'Not graded'], ['confirmed', 'Confirmed'], ['probable', 'Probable'], ['lead', 'Lead only'], ['rejected', 'Rejected']];
const pick = (list: readonly string[]): Options => list.map((x): [string, string] => [x, x.charAt(0).toUpperCase() + x.slice(1).replace(/-/g, ' ')]);
const NOT_SAID: Options = [['', 'Not said']];
const DATE_HINT = 'A date or a year, as the source gives it.';
/* the fields of the kinds of record a member's or an assistant's proposal usually is (services/api/src/db/facts.ts);
   any other kind is edited through the fields the proposal itself carries */
const FACT_FIELDS: Record<string, readonly FactField[]> = {
  occupation: [{ f: 'title', label: 'The work', also: ['occupation'] }, { f: 'sector', label: 'Line of work' }, { f: 'organization', label: 'Who for', also: ['employer'] }, { f: 'place', label: 'Where (town or city)' }, { f: 'from', label: 'From', hint: DATE_HINT }, { f: 'to', label: 'Until', hint: DATE_HINT }, { f: 'note', label: 'Note', long: true }, { f: 'grade', label: 'How sure the record is', options: FACT_GRADES }],
  name: [{ f: 'full', label: 'The name, as it is written', also: ['full_text', 'name'] }, { f: 'kind', label: 'What kind of name', options: NAME_KINDS.concat([['title', 'Title']]) }, { f: 'given', label: 'Given names' }, { f: 'surname', label: 'Surname' }, { f: 'from_year', label: 'Used from (year)', int: true }],
  alternate: [{ f: 'field', label: 'What the records disagree about', options: ALT_FIELDS.concat([['burial_place', 'Where they are buried']]) }, { f: 'value', label: 'What the other record says', long: true, also: ['alternate'] }, { f: 'preferred', label: 'What the family record keeps', long: true, hint: 'Left empty, the value the record has now is shown beside it.' }, { f: 'note', label: 'Note', long: true }, { f: 'grade', label: 'How sure the other record is', options: FACT_GRADES }],
  milestone: [{ f: 'title', label: 'What happened' }, { f: 'kind', label: 'Kind', options: pick(['education', 'election', 'office', 'religious', 'legal', 'property', 'honour', 'census', 'membership', 'work', 'military', 'migration', 'residence', 'other']) }, { f: 'date', label: 'When', hint: DATE_HINT, also: ['from'] }, { f: 'end', label: 'Until', also: ['to'] }, { f: 'place', label: 'Where (town or city)' }, { f: 'text', label: 'In a few sentences', long: true, also: ['note'] }, { f: 'organization', label: 'Organisation' }, { f: 'outcome', label: 'Outcome' }],
  association: [{ f: 'other_name', label: 'The other person, as written', also: ['other_name_text'] }, { f: 'kind', label: 'Kind of tie', options: pick(['guardian', 'godparent', 'witness', 'bondsman', 'executor', 'administrator', 'apprentice', 'master', 'neighbour', 'comrade', 'other']) }, { f: 'date', label: 'When', hint: DATE_HINT }, { f: 'note', label: 'Note', long: true }],
};
/* what a record points at: shown, not edited here (who or what a fact is about is not a wording to correct) */
/* `cc` and `rg` travel beside `place` (the country and region for the map): the place control reads and keeps them */
const PLACE_CODES = ['cc', 'rg'];
/* the fields that are a date (written by the date control) or a place (the place control) */
const DATE_FIELDS = ['from', 'to', 'date', 'end'];
const REFS = ['id', 'person', 'person_id', 'subject', 'subject_table', 'other', 'held_by', 'received_by', 'linked_person', 'service', 'battle', 'conflict', 'side', 'source'];
const LONG = /note|text|summary|description|fate|ties|value|preferred/;
const INTS = /(^|_)(year|sequence)$/;
const FACT_TITLE: Record<string, string> = { occupation: 'Work', milestone: 'A milestone', service: 'Military service', 'service-battle': 'A battle in someone’s service', name: 'Another name', enslaved: 'A record of an enslaved person', alternate: 'Another record says otherwise', association: 'A tie to another person' };

function factEditor(box: HTMLElement, s: Proposal, id: (k: string) => string): DraftEditor {
  const p = s.proposed || {}, f = isRecord(p.fact) ? p.fact : {}, type = str(f.type);
  const known = FACT_FIELDS[type] || [];
  /* the fields of the form: the kind's own, each under the name the proposal used for it, then whatever else the proposal says in words or figures */
  const fields: FactField[] = known.map((k) => { const used = [k.f].concat(k.also || []).find((x) => f[x] !== undefined && f[x] !== null && f[x] !== ''); return used && used !== k.f ? Object.assign({}, k, { f: used }) : k; });
  Object.keys(f).forEach((k) => {
    const x = f[k];
    if (k === 'type' || REFS.indexOf(k) >= 0 || PLACE_CODES.indexOf(k) >= 0 || fields.some((y) => y.f === k) || (typeof x !== 'string' && typeof x !== 'number')) return;
    fields.push({ f: k, label: k.charAt(0).toUpperCase() + k.slice(1).replace(/[_-]+/g, ' '), long: LONG.test(k), int: INTS.test(k) });
  });
  const about = str(f.person) || str(f.subject), who = about && named(about) ? personName(about) : about;
  const isPlace = (k: FactField): boolean => k.f === 'place', isDate = (k: FactField): boolean => DATE_FIELDS.indexOf(k.f) >= 0 && !k.options && !k.int;
  const control = (k: FactField): string => {
    const value = str(f[k.f]);
    if (isPlace(k)) return placeField(id(k.f), k.label.replace(/ \(town or city\)$/, ''), { value, cc: str(f.cc), rg: str(f.rg), hint: 'The town or city. Please do not enter a street address.' });
    if (isDate(k)) return dateField(id(k.f), k.label, false, value, { sure: true });
    if (k.options) return field({ id: id(k.f), label: k.label, options: withCurrent(NOT_SAID.concat(k.options), value), value, hint: k.hint });
    return field({ id: id(k.f), label: k.label, optional: true, value, textarea: !!k.long, rows: 2, hint: k.hint, attrs: k.int ? ' inputmode="numeric" maxlength="4" autocomplete="off"' : ' autocomplete="off"' });
  };
  /* short fields side by side, long ones on their own */
  let html = '', pair: string[] = [];
  const flush = (): void => { if (pair.length) html += pair.length === 2 ? '<div class="two">' + pair.join('') + '</div>' : pair[0]; pair = []; };
  fields.forEach((k) => { if (k.long || isPlace(k) || isDate(k)) { flush(); html += control(k); } else { pair.push(control(k)); if (pair.length === 2) flush(); } });
  flush();
  box.innerHTML = '<fieldset class="group de"><legend>' + esc(FACT_TITLE[type] || 'The record') + ', as it will be written</legend>' +
    (who ? '<p class="note">About <b>' + esc(who) + '</b>. Whom a record is about is not changed here: choose Don’t keep if it names the wrong person.</p>' : '') +
    '<p class="hint">Change what should read differently; a field left empty is left out of the record.</p>' + html + '</fieldset>';
  const dateOn: Record<string, DateControl> = {}, placeAt: Record<string, { c: PlaceControl; open: PlaceValue }> = {};
  fields.forEach((k) => {
    if (isPlace(k)) { const c = placeWire(id(k.f)); placeAt[k.f] = { c, open: c.read() }; }
    else if (isDate(k)) { dateWire(id(k.f)); dateOn[k.f] = dateControl(id(k.f)); }
  });
  /* where the form's own control for a field takes the focus */
  const focusOf = (k: FactField): string => (placeAt[k.f] ? placeAt[k.f].c.focusId() : dateOn[k.f] ? dateOn[k.f].focusId() : id(k.f));
  return {
    kind: 'fact',
    read: () => {
      const errors: FormError[] = [], fact: FactEdit = { type };
      /* what the form does not show travels as it was sent */
      Object.keys(f).forEach((k) => { if (k !== 'type' && !fields.some((y) => y.f === k) && !(placeAt.place && PLACE_CODES.indexOf(k) >= 0)) fact[k] = f[k]; });
      fields.forEach((k) => {
        if (placeAt[k.f]) {
          /* a place left alone goes back as it came, with the codes it came with; a changed one with the codes of the control */
          const { c, open } = placeAt[k.f], v = c.check(errors, { what: 'the place', maxLen: 160, original: str(f[k.f]) });
          if (!v.text) return;
          if (samePlace(v, open)) { fact[k.f] = tidy(str(f[k.f])); if (str(f.cc)) fact.cc = str(f.cc); if (str(f.rg)) fact.rg = str(f.rg); }
          else { fact[k.f] = v.text; if (v.cc) fact.cc = v.cc; if (v.rg) fact.rg = v.rg; }
          return;
        }
        if (dateOn[k.f]) {
          const stored = str(f[k.f]), t = dateOn[k.f].check(errors, { what: 'the date', maxLen: 160, original: stored });
          if (t) fact[k.f] = sameText(t, stored) ? tidy(stored) : t;
          return;
        }
        const x = tidy(val(id(k.f)));
        if (!x) return;
        if (k.int && !/^\d{1,4}$/.test(x)) { errors.push({ id: id(k.f), msg: k.label + ': give a year in figures, like 1904, or leave it empty.' }); return; }
        fact[k.f] = k.int ? Number(x) : x;
      });
      return { edit: { fact }, errors };
    },
    refusal: (e) => {
      /* "title is needed.", "place: give the town…": the API names the field first */
      const m = e.message || 'The record could not be written. Try again.', named = (/^([a-z_]+)\b/.exec(m) || ['', ''])[1];
      const hit = fields.find((k) => k.f === named || (known.find((y) => y.f === named)?.also || []).indexOf(k.f) >= 0);
      return { id: hit ? focusOf(hit) : '', msg: hit && /street address/i.test(m) ? TOWN_ONLY : m };
    },
  };
}

/* ====================================================================================================
   A chapter
   ==================================================================================================== */
/* The text of a body of paragraphs and headings in the notation of the "Write a story" page (an empty line
   between paragraphs, "#" before a heading), and back: the two below mirror `blocksOfText` of stories.ts. */
function textOf(body: readonly StoryBlock[]): string {
  return body.map((b) => (b.type === 'heading' ? '# ' + b.text : b.type === 'text' ? b.text.replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '')).filter(Boolean).join('\n\n');
}
function blocksOf(text: string): StoryBlock[] {
  return text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((x) => x.trim()).filter(Boolean).map((para): StoryBlock => {
    const h = /^#{1,3}\s*(\S.*)$/.exec(para);
    if (h && para.indexOf('\n') < 0) return { type: 'heading', text: h[1].replace(/[<>]/g, '').trim() };
    return { type: 'text', text: para.replace(/\s*\n\s*/g, ' ').split(/(<\/?(?:b|i|em)>)/g).map((t, i) => (i % 2 ? t : t.replace(/</g, '&lt;').replace(/>/g, '&gt;'))).join('') };
  });
}
/* a body the text box can hold without losing anything: paragraphs (citing no source by number) and headings */
function plainBody(raw: readonly unknown[]): StoryBlock[] | null {
  const out: StoryBlock[] = [];
  for (const b of raw) {
    if (!isRecord(b) || typeof b.text !== 'string' || !b.text.trim()) return null;
    if (b.type === 'heading' && Object.keys(b).length === 2) out.push({ type: 'heading', text: b.text });
    else if (b.type === 'text' && Object.keys(b).length === 2) out.push({ type: 'text', text: b.text });
    else return null;
  }
  return out;
}

function storyEditor(box: HTMLElement, s: Proposal, id: (k: string) => string): DraftEditor {
  const found = draftOf(s), d = isRecord(found) ? found : {}, raw: readonly unknown[] = Array.isArray(d.body) ? d.body : [], plain = plainBody(raw);
  const noAngles = (x: string): string => x.replace(/[<>]/g, '').trim();
  box.innerHTML = '<fieldset class="group de"><legend>The story, as it will be published</legend>' +
    field({ id: id('title'), label: 'Title', required: true, value: str(d.title), attrs: ' maxlength="' + DRAFT_LIMITS.title + '"' }) +
    field({ id: id('dek'), label: 'One line about it', optional: true, value: str(d.dek), hint: 'Shown under the title.', attrs: ' maxlength="' + DRAFT_LIMITS.dek + '"' }) +
    (plain ? field({ id: id('text'), label: 'The story', textarea: true, rows: 12, required: true, value: textOf(plain), hint: 'Leave an empty line between paragraphs. A line that starts with # becomes a heading.' })
      : '<p class="note">The body of this story has more than paragraphs and headings in it (pictures, quotes, cards, a map or cited sources), which this form cannot hold: <b>the body is published as it was sent</b>, shown above. Its title and the line under it can be changed here.</p>') +
    '<div class="actions"><button type="button" class="btn quiet small" id="' + id('see') + '" aria-expanded="false" aria-controls="' + id('out') + '">See how it will look</button></div><div class="de-preview panel" id="' + id('out') + '" hidden></div></fieldset>';
  function read(): { edit: DraftEdit; errors: FormError[] } {
    const errors: FormError[] = [], title = noAngles(val(id('title'))), dek = noAngles(val(id('dek')));
    const body: readonly unknown[] = plain ? blocksOf(u.el(id('text'), HTMLTextAreaElement).value) : raw;
    if (title.length < DRAFT_LIMITS.titleMin) errors.push({ id: id('title'), msg: 'Give the story a title.' });
    if (plain) {
      const blocks = blocksOf(u.el(id('text'), HTMLTextAreaElement).value);
      if (!blocks.some((b) => b.type === 'text')) errors.push({ id: id('text'), msg: 'The story needs at least one paragraph.' });
      else if (blocks.length > DRAFT_LIMITS.blocks) errors.push({ id: id('text'), msg: 'The story has more than ' + DRAFT_LIMITS.blocks + ' paragraphs and headings.' });
      else if (blocks.some((b) => b.type === 'text' && b.text.length > DRAFT_LIMITS.text)) errors.push({ id: id('text'), msg: 'One paragraph is very long. Break it up with an empty line.' });
      else if (blocks.some((b) => b.type === 'heading' && b.text.length > DRAFT_LIMITS.heading)) errors.push({ id: id('text'), msg: 'A heading (a line that starts with #) is very long. Shorten it, or take the # away.' });
    }
    const story: StoryEdit = { title, body };
    if (dek) story.dek = dek;
    (['slug', 'kicker', 'branch', 'side', 'hero'] as const).forEach((k) => { const x = d[k]; if (typeof x === 'string' && x) story[k] = x; });
    if (strings(d.people).length) story.people = strings(d.people);
    return { edit: { story }, errors };
  }
  const see = u.el(id('see')), out = u.el(id('out'));
  see.addEventListener('click', () => {
    const r = read();
    out.hidden = false; see.setAttribute('aria-expanded', 'true');
    if (typeof v.storyPreview === 'function' && r.edit.story) v.storyPreview(r.edit.story, out);
    else out.innerHTML = '<p class="note">The preview cannot be drawn here.</p>';
  });
  return {
    kind: 'story',
    read,
    /* "body[3]: …" names a block; the form has one box for the whole text */
    refusal: (e) => ({ id: /^title\b/i.test(e.message || '') ? id('title') : /^dek\b/i.test(e.message || '') ? id('dek') : plain && /^body\b/i.test(e.message || '') ? id('text') : '', msg: e.message || 'The story could not be published. Try again.' }),
  };
}
