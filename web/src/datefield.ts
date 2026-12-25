/* A date as a year, and a month and a day if the person likes: the control of the setup's date of birth
   (setup.ts), of when a picture was taken and of every date of "My story" (story.ts), and of the dates of a
   journey and of a fact on the Suggest a change page (account.ts).

   It writes the same text the API reads (`yearIn` takes the four digits): "14 March 1950", "March 1950" or
   "1950". `id` is the year's input (errors are shown and focused there); the month is `<id>-m`, the day `<id>-d`.

   With `sure` (dates of history, never a living person's own birthday) a "How sure" list stands beside it
   (`<id>-q`): Exact (the default), About, Before, After, Between two dates (a second Year / Month / Day:
   `<id>-2`, `<id>-2-m`, `<id>-2-d`), and "Written another way", which swaps the parts for one text box
   (`<id>-asis`) for a date kept exactly as a document writes it ("9 March 1636/7"). The text each writes, and
   how a stored text is read back, are date-text.ts. A stored date the parts cannot write again letter for
   letter opens as written, so it is saved unchanged.

   To use it: `dateField(...)` gives the HTML; `dateWire(id)` once it is on the page; then `dateControl(id)`
   (or the plain functions below it) reads, sets and checks it. */
import './ui.ts';
import { u } from './core.ts';
import { MONTHS, NO_DATE, SURE_OPTIONS, blankDate, composeDate, dateParts, dateProblem, dateText, daysIn, parseDate } from './date-text.ts';
import type { DateParts, DateRules, DateValue, Sure } from './date-text.ts';
import type { FormError } from './ui.ts';

export { MONTHS, dateParts, dateText, composeDate, parseDate };
export type { DateParts, DateValue, DateRules, Sure };

const esc = u.esc, field = u.field, val = u.val;

export interface DateFieldOptions {
  /** HTML under the legend; by default "The year is enough. Add the month and the day if you like." */
  hint?: string;
  /** A birthday: the browser may fill it from the person's own details (`bday-*`). */
  bday?: boolean;
  /** The year box takes any short text ("about 1998"), not only four digits. (Kept for older callers; a date
      of history uses `sure` instead.) */
  loose?: boolean;
  /** The "How sure" list beside the date: for dates of history, never for a living person's own birthday. */
  sure?: boolean;
}

function dayOptions(d: DateParts): string {
  let h = '<option value="">Day (optional)</option>';
  for (let i = 1, n = daysIn(d.year, d.month); i <= n; i++) h += '<option value="' + i + '"' + (i === d.day ? ' selected' : '') + '>' + i + '</option>';
  return h;
}
const MONTH_OPTIONS: [string, string][] = [['', 'Month (optional)'] as [string, string]].concat(MONTHS.map((m, i) => [String(i + 1), m] as [string, string]));
/* one Year / Month / Day row; `id` is the year */
function partsRow(id: string, d: DateParts, required: boolean, o: DateFieldOptions): string {
  const ac = (x: string): string => (o.bday ? 'bday-' + x : 'off');
  /* a phone's number pad has no letters: a loose year gets the ordinary keyboard */
  const yearAttrs = o.loose ? ' maxlength="80"' : ' inputmode="numeric" maxlength="4" pattern="[0-9]{4}"';
  return '<div class="dob-row">' +
    field({ id, label: 'Year', required, autocomplete: ac('year'), value: d.year, cls: 'dob-y' + (o.loose ? ' dob-loose' : ''), attrs: yearAttrs }) +
    field({ id: id + '-m', label: 'Month', autocomplete: ac('month'), value: String(d.month || ''), options: MONTH_OPTIONS }) +
    '<div class="field"><label for="' + id + '-d">Day</label><select id="' + id + '-d" name="' + id + '-d" autocomplete="' + ac('day') + '" aria-describedby="' + id + '-d-hint ' + id + '-d-err"' + (d.month ? '' : ' disabled') + '>' + dayOptions(d) + '</select>' +
    '<p class="hint" id="' + id + '-d-hint"' + (d.month ? ' hidden' : '') + '>Choose a month first.</p><p class="field-err" id="' + id + '-d-err" hidden></p></div></div>';
}

export function dateField(id: string, legend: string, required: boolean, value: string, o: DateFieldOptions = { bday: true }): string {
  const head = '<legend>' + esc(legend) + (required ? '' : ' <span class="opt">(optional)</span>') + '</legend>';
  if (!o.sure) {
    const d = dateParts(value);
    return '<fieldset class="group dob" id="' + id + '-box" aria-describedby="' + id + '-hint">' + head +
      '<p class="hint" id="' + id + '-hint">' + (o.hint || 'The year is enough. Add the month and the day if you like.') + '</p>' + partsRow(id, d, required, o) + '</fieldset>';
  }
  const v = parseDate(value), plain = { ...o, loose: false };
  return '<fieldset class="group dob dq" id="' + id + '-box" data-sure="' + v.sure + '" aria-describedby="' + id + '-hint">' + head +
    '<p class="hint" id="' + id + '-hint">' + (o.hint || 'The year is enough. Add the month and the day if you know them.') + '</p>' +
    '<div class="dq-sure">' + field({ id: id + '-q', label: 'How sure', value: v.sure, options: SURE_OPTIONS }) + '</div>' +
    '<div class="dq-parts" id="' + id + '-parts"' + (v.sure === 'asis' ? ' hidden' : '') + '>' + partsRow(id, v.from, required, plain) +
    '<fieldset class="dq-and" id="' + id + '-and"' + (v.sure === 'between' ? '' : ' hidden') + '><legend>And the later date</legend>' + partsRow(id + '-2', v.to, false, plain) + '</fieldset></div>' +
    '<div class="dq-asis" id="' + id + '-asis-box"' + (v.sure === 'asis' ? '' : ' hidden') + '>' +
    field({ id: id + '-asis', label: 'The date, written as the document has it', value: v.asis, hint: 'Only when the lists cannot say it: a double date such as “9 March 1636/7”, or a feast day.', attrs: ' maxlength="160" autocomplete="off" spellcheck="false"' }) + '</div></fieldset>';
}

/* ---------- the Year / Month / Day parts ---------- */

export function dateRead(id: string): DateParts {
  const m = Number(val(id + '-m')) || 0;
  return { year: val(id), month: m, day: m ? Number(val(id + '-d')) || 0 : 0 };
}
function redraw(id: string, d: DateParts): void {
  const day = u.el(id + '-d', HTMLSelectElement);
  if (d.day > daysIn(d.year, d.month)) d.day = 0;
  day.innerHTML = dayOptions(d); day.disabled = !d.month; u.el(id + '-d-hint').hidden = !!d.month;
}
/** Puts a date into the control's Year / Month / Day (all empty clears it). */
export function dateSet(id: string, d: DateParts): void {
  u.el(id, HTMLInputElement).value = d.year;
  u.el(id + '-m', HTMLSelectElement).value = d.month ? String(d.month) : '';
  redraw(id, { year: d.year, month: d.month, day: d.month ? d.day : 0 });
}
function wireParts(id: string): void {
  const y = u.el(id, HTMLInputElement), m = u.el(id + '-m', HTMLSelectElement);
  m.addEventListener('change', () => { redraw(id, dateRead(id)); });
  y.addEventListener('input', () => { if (m.value === '2') redraw(id, dateRead(id)); });
}

/* ---------- the whole control, with "How sure" ---------- */

function hasSure(id: string): boolean { return !!u.$(id + '-q', HTMLSelectElement); }
function sureOf(id: string): Sure { const q = u.$(id + '-q', HTMLSelectElement); const s = q ? q.value : 'exact'; return SURE_OPTIONS.some((x) => x[0] === s) ? s as Sure : 'exact'; }
/* the parts shown for the "How sure" chosen */
function showSure(id: string): void {
  const s = sureOf(id);
  u.el(id + '-parts').hidden = s === 'asis';
  u.el(id + '-and').hidden = s !== 'between';
  u.el(id + '-asis-box').hidden = s !== 'asis';
  u.el(id + '-box').dataset.sure = s;
}
/** The date as given: every part, whether shown or not, with what "How sure" says. */
export function dateValueRead(id: string): DateValue {
  if (!hasSure(id)) return { ...blankDate(), from: dateRead(id) };
  return { sure: sureOf(id), from: dateRead(id), to: dateRead(id + '-2'), asis: val(id + '-asis') };
}
/** The text the date writes ('' when nothing is given). */
export function dateValueText(id: string): string { return composeDate(dateValueRead(id)); }
/** Puts a stored date into the control: into the parts when they write it again exactly, else as written. */
export function dateValueSet(id: string, text: string): void {
  if (!hasSure(id)) { dateSet(id, dateParts(text)); return; }
  const v = parseDate(text);
  u.el(id + '-q', HTMLSelectElement).value = v.sure;
  dateSet(id, v.from); dateSet(id + '-2', v.to);
  u.el(id + '-asis', HTMLInputElement).value = v.asis;
  showSure(id);
}
/** The id of the part a problem of this kind is shown at (and focused). */
export function datePartId(id: string, part: 'from' | 'to' | 'asis'): string { return part === 'to' ? id + '-2' : part === 'asis' ? id + '-asis' : id; }
/** The text of the date, with what is wrong with it pushed onto `errs` at the part it is about. */
export function dateValueCheck(id: string, errs: FormError[], r: DateRules = {}): string {
  const v = dateValueRead(id), p = dateProblem(v, r);
  if (p) errs.push({ id: datePartId(id, p.part), msg: p.msg });
  return composeDate(v);
}
/** Only "Exact" (a living person's own birthday): the "How sure" list is hidden, and a date written otherwise stays as it was. */
export function dateSureLock(id: string, exactOnly: boolean): void {
  const q = u.$(id + '-q', HTMLSelectElement); if (!q) return;
  const box = q.closest<HTMLElement>('.dq-sure'); if (box) box.hidden = exactOnly;
  if (exactOnly && q.value !== 'exact' && q.value !== 'asis') { q.value = 'exact'; showSure(id); }
}
/** The days follow the month and the year; with no month there is no day; "How sure" shows the parts it needs. */
export function dateWire(id: string): void {
  wireParts(id);
  if (!hasSure(id)) return;
  wireParts(id + '-2');
  const q = u.el(id + '-q', HTMLSelectElement);
  let was = sureOf(id);
  q.addEventListener('change', () => {
    const now = sureOf(id);
    /* going to "Written another way" starts the box from what the parts said; coming back reads the box into the parts when it can */
    if (now === 'asis' && was !== 'asis') {
      const box = u.el(id + '-asis', HTMLInputElement);
      if (!box.value.trim()) box.value = composeDate({ ...dateValueRead(id), sure: was });
    } else if (was === 'asis' && now !== 'asis') {
      const back = parseDate(val(id + '-asis'));
      if (back.sure !== 'asis') { dateSet(id, back.from); dateSet(id + '-2', back.to); }
    }
    was = now;
    showSure(id);
  });
}

/** One control's whole interface, for a form that has several. */
export interface DateControl {
  read(): DateValue;
  text(): string;
  set(text: string): void;
  /** the text, with a problem pushed onto `errs` */
  check(errs: FormError[], r?: DateRules): string;
  /** the id to focus: the year, or the written words */
  focusId(): string;
  clear(): void;
}
export function dateControl(id: string): DateControl {
  return {
    read: () => dateValueRead(id),
    text: () => dateValueText(id),
    set: (t) => { dateValueSet(id, t); },
    check: (errs, r) => dateValueCheck(id, errs, r),
    focusId: () => (hasSure(id) && sureOf(id) === 'asis' ? id + '-asis' : id),
    clear: () => { dateValueSet(id, ''); },
  };
}
export { NO_DATE };
