/* A date as a year, and a month and a day if the person likes: the control of the setup's date of birth
   (setup.ts) and of when a picture was taken (story.ts).

   It writes the same text the API reads (`yearIn` takes the four digits): "14 March 1950", "March 1950" or
   "1950". `id` is the year's input (errors are shown and focused there); the month is `<id>-m`, the day `<id>-d`.
   With `loose` the year box takes any short text that holds a year ("about 1998"), for dates that were typed
   as free text before the control existed and for pictures whose year is a guess. */
import './ui.ts';
import { u } from './core.ts';

const esc = u.esc, field = u.field, val = u.val;

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export interface DateParts { year: string; month: number; day: number }
export interface DateFieldOptions {
  /** HTML under the legend; by default "The year is enough. Add the month and the day if you like." */
  hint?: string;
  /** A birthday: the browser may fill it from the person's own details (`bday-*`). */
  bday?: boolean;
  /** The year box takes any short text ("about 1998"), not only four digits. */
  loose?: boolean;
}

/** The text back into its parts, so the control keeps what was chosen when the form is drawn again. */
export function dateParts(s: string): DateParts {
  const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(s.trim());
  if (iso && +iso[2] >= 1 && +iso[2] <= 12) return { year: iso[1], month: +iso[2], day: iso[3] && +iso[3] >= 1 && +iso[3] <= 31 ? +iso[3] : 0 };
  const w = s.split(/\s+/).filter(Boolean), mi = w.findIndex((x) => MONTHS.indexOf(x) >= 0);
  if (mi < 0) return { year: s.trim(), month: 0, day: 0 };
  const d = mi > 0 ? Number(w[mi - 1]) : 0;
  return { year: w.slice(mi + 1).join(' '), month: MONTHS.indexOf(w[mi]) + 1, day: d >= 1 && d <= 31 ? d : 0 };
}
export function dateText(d: DateParts): string { return (d.month ? (d.day ? d.day + ' ' : '') + MONTHS[d.month - 1] + ' ' : '') + d.year; }
/* days in the month chosen; February of a year not (yet) given has 29 */
function daysIn(year: string, month: number): number { return month ? new Date(/^\d{4}$/.test(year) ? Number(year) : 2000, month, 0).getDate() : 31; }
function dayOptions(d: DateParts): string {
  let h = '<option value="">Day (optional)</option>';
  for (let i = 1, n = daysIn(d.year, d.month); i <= n; i++) h += '<option value="' + i + '"' + (i === d.day ? ' selected' : '') + '>' + i + '</option>';
  return h;
}
export function dateField(id: string, legend: string, required: boolean, value: string, o: DateFieldOptions = { bday: true }): string {
  const d = dateParts(value), ac = (x: string): string => (o.bday ? 'bday-' + x : 'off');
  /* a phone's number pad has no letters: a loose year gets the ordinary keyboard */
  const yearAttrs = o.loose ? ' maxlength="80"' : ' inputmode="numeric" maxlength="4" pattern="[0-9]{4}"';
  return '<fieldset class="group dob" aria-describedby="' + id + '-hint"><legend>' + esc(legend) + (required ? '' : ' <span class="opt">(optional)</span>') + '</legend>' +
    '<p class="hint" id="' + id + '-hint">' + (o.hint || 'The year is enough. Add the month and the day if you like.') + '</p><div class="dob-row">' +
    field({ id, label: 'Year', required, autocomplete: ac('year'), value: d.year, cls: 'dob-y' + (o.loose ? ' dob-loose' : ''), attrs: yearAttrs }) +
    field({ id: id + '-m', label: 'Month', autocomplete: ac('month'), value: String(d.month || ''), options: [['', 'Month (optional)'] as [string, string]].concat(MONTHS.map((m, i) => [String(i + 1), m] as [string, string])) }) +
    '<div class="field"><label for="' + id + '-d">Day</label><select id="' + id + '-d" name="' + id + '-d" autocomplete="' + ac('day') + '" aria-describedby="' + id + '-d-hint"' + (d.month ? '' : ' disabled') + '>' + dayOptions(d) + '</select>' +
    '<p class="hint" id="' + id + '-d-hint"' + (d.month ? ' hidden' : '') + '>Choose a month first.</p></div></div></fieldset>';
}
export function dateRead(id: string): DateParts {
  const m = Number(val(id + '-m')) || 0;
  return { year: val(id), month: m, day: m ? Number(val(id + '-d')) || 0 : 0 };
}
function redraw(id: string, d: DateParts): void {
  const day = u.el(id + '-d', HTMLSelectElement);
  if (d.day > daysIn(d.year, d.month)) d.day = 0;
  day.innerHTML = dayOptions(d); day.disabled = !d.month; u.el(id + '-d-hint').hidden = !!d.month;
}
/** Puts a date into the control (all empty clears it). */
export function dateSet(id: string, d: DateParts): void {
  u.el(id, HTMLInputElement).value = d.year;
  u.el(id + '-m', HTMLSelectElement).value = d.month ? String(d.month) : '';
  redraw(id, { year: d.year, month: d.month, day: d.month ? d.day : 0 });
}
/** The days follow the month and the year; with no month there is no day. */
export function dateWire(id: string): void {
  const y = u.el(id, HTMLInputElement), m = u.el(id + '-m', HTMLSelectElement);
  m.addEventListener('change', () => { redraw(id, dateRead(id)); });
  y.addEventListener('input', () => { if (m.value === '2') redraw(id, dateRead(id)); });
}
