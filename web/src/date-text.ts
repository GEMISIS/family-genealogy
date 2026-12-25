/* A date as the forms write it, without the page: the parts of the Year / Month / Day control (datefield.ts),
   how sure the date is, and the text the API reads (services/api/src/db/records.ts, `parseDate`).

   The text is the record's own way of writing a date, so the API reads the year, the qualifier and a
   second year from it exactly as it does for the research's dates:

     exact     "14 March 1950", "March 1950", "1950"
     about     "about 1850"
     before    "before 12 May 1900"
     after     "after 1850"
     between   "between 1848 and 1850", "between March 1848 and 2 June 1850"
     asis      the words exactly as a document writes them ("9 March 1636/7"): the one way to write a date
               freely, and only when it is chosen

   A stored text is read back into the parts only when the parts write it again letter for letter; anything
   else ("c. 1850", "2001-05-03", "Lady Day 1700") opens as written, so saving it again changes nothing.
   No DOM here: the unit tests (date-text.test.ts) run under Node. */

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export interface DateParts { year: string; month: number; day: number }
export const NO_DATE: DateParts = { year: '', month: 0, day: 0 };

/** The text back into its parts, so the control keeps what was chosen when the form is drawn again. */
export function dateParts(s: string): DateParts {
  const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(s.trim());
  if (iso && +iso[2] >= 1 && +iso[2] <= 12) return { year: iso[1], month: +iso[2], day: iso[3] && +iso[3] >= 1 && +iso[3] <= 31 ? +iso[3] : 0 };
  const w = s.split(/\s+/).filter(Boolean), mi = w.findIndex((x) => MONTHS.indexOf(x) >= 0);
  if (mi < 0) return { year: s.trim(), month: 0, day: 0 };
  const d = mi > 0 ? Number(w[mi - 1]) : 0;
  return { year: w.slice(mi + 1).join(' '), month: MONTHS.indexOf(w[mi]) + 1, day: d >= 1 && d <= 31 ? d : 0 };
}
/** "14 March 1950", "March 1950", "1950" ('' with no year). */
export function dateText(d: DateParts): string { return (d.month ? (d.day ? d.day + ' ' : '') + MONTHS[d.month - 1] + ' ' : '') + d.year; }
/** Days in the month chosen; February of a year not (yet) given has 29. */
export function daysIn(year: string, month: number): number { return month ? new Date(/^\d{4}$/.test(year) ? Number(year) : 2000, month, 0).getDate() : 31; }

/* ---------- how sure ---------- */

export type Sure = 'exact' | 'about' | 'before' | 'after' | 'between' | 'asis';
/** The "How sure" list, in its order: Exact first, as the default. */
export const SURE_OPTIONS: readonly (readonly [Sure, string])[] = [['exact', 'Exact'], ['about', 'About'], ['before', 'Before'], ['after', 'After'], ['between', 'Between two dates'], ['asis', 'Written another way']];
export interface DateValue {
  sure: Sure;
  /** the date (the earlier one of "between") */
  from: DateParts;
  /** the later date of "between"; empty otherwise */
  to: DateParts;
  /** the words as written, for "Written another way" */
  asis: string;
}
export function blankDate(): DateValue { return { sure: 'exact', from: { ...NO_DATE }, to: { ...NO_DATE }, asis: '' }; }

/** The text the API takes for a date ('' when nothing is given). */
export function composeDate(v: DateValue): string {
  if (v.sure === 'asis') return v.asis.replace(/\s+/g, ' ').trim();
  const a = dateText(v.from).trim();
  if (!a) return '';
  if (v.sure === 'about' || v.sure === 'before' || v.sure === 'after') return v.sure + ' ' + a;
  if (v.sure === 'between') { const b = dateText(v.to).trim(); return b ? 'between ' + a + ' and ' + b : 'between ' + a; }
  return a;
}

/* a date of the control's own making: four digits, a real month and day, written exactly as dateText writes it */
function strict(s: string): DateParts | null {
  const d = dateParts(s);
  if (!/^\d{4}$/.test(d.year) || dateText(d) !== s) return null;
  if (d.day && d.day > daysIn(d.year, d.month)) return null;
  return d;
}
/** A stored date back into the control: the parts when they write it again exactly, else "Written another way". */
export function parseDate(s: string): DateValue {
  const t = String(s || '');
  const v = blankDate();
  if (!t.trim()) return v;
  const q = /^(about|before|after) (.+)$/.exec(t), q1 = q ? strict(q[2]) : null;
  if (q && q1) return { ...v, sure: q[1] as Sure, from: q1 };
  const b = /^between (.+?) and (.+)$/.exec(t), b1 = b ? strict(b[1]) : null, b2 = b ? strict(b[2]) : null;
  if (b1 && b2 && order(b1, b2) < 0) return { ...v, sure: 'between', from: b1, to: b2 };
  const e = strict(t);
  if (e) return { ...v, from: e };
  return { ...v, sure: 'asis', asis: t };
}
/* earlier < 0 < later; a date given only to the year (or month) is placed at its start */
function order(a: DateParts, b: DateParts): number {
  return (Number(a.year) - Number(b.year)) || (a.month - b.month) || (a.day - b.day);
}

/** Where a problem is: the first date, the second (of "between"), the written words, or the "How sure" list. */
export type DatePart = 'from' | 'to' | 'asis';
export interface DateProblem { part: DatePart; msg: string }
export interface DateRules {
  /** "the date", "the date it was taken": what the messages call it */
  what?: string;
  required?: boolean;
  /** the earliest and the latest year (default 1000 and this year) */
  min?: number;
  max?: number;
  /** the longest text the API keeps for this date */
  maxLen?: number;
  /** the text the form opened with: written another way and unchanged, it is let through as it was */
  original?: string;
}
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** What is wrong with a date as given; null when it can be sent (an empty optional date can). */
export function dateProblem(v: DateValue, r: DateRules = {}): DateProblem | null {
  const what = r.what || 'the date', min = r.min ?? 1000, max = r.max ?? new Date().getFullYear(), maxLen = r.maxLen ?? 80;
  const text = composeDate(v);
  /* a stored date, opened and sent back unchanged, is not judged again */
  if (text && r.original !== undefined && text === r.original.replace(/\s+/g, ' ').trim()) return null;
  if (v.sure === 'asis') {
    if (!text) return r.required ? { part: 'asis', msg: 'Write ' + what + ' as the document gives it, or choose “Exact” and give the year.' } : null;
    if (text.length > maxLen) return { part: 'asis', msg: cap(what) + ' can be at most ' + maxLen + ' characters (it has ' + text.length + ').' };
    if (/[<>]/.test(text)) return { part: 'asis', msg: cap(what) + ' must be plain text: leave out < and >.' };
    return null;
  }
  const year = (d: DateParts, part: DatePart, which: string): DateProblem | null => {
    if (!d.year) return { part, msg: d.month ? 'Add the year' + which + ', or leave the month empty.' : 'Add the year' + which + '.' };
    if (!/^\d{4}$/.test(d.year)) return { part, msg: 'Give the year' + which + ' with four digits, for example ' + Math.min(max, 1923) + '.' };
    const n = Number(d.year);
    if (n < min || n > max) return { part, msg: 'The year' + which + ' must be from ' + min + ' to ' + max + '.' };
    return null;
  };
  if (!v.from.year && !v.from.month) {
    if (v.sure === 'between' && (v.to.year || v.to.month)) return { part: 'from', msg: 'Add the earlier year as well.' };
    return r.required ? { part: 'from', msg: 'Add the year of ' + what + '.' } : null;
  }
  const p1 = year(v.from, 'from', v.sure === 'between' ? ' of the earlier date' : '');
  if (p1) return p1;
  if (v.sure === 'between') {
    const p2 = year(v.to, 'to', ' of the later date');
    if (p2) return p2;
    if (order(v.from, v.to) >= 0) return { part: 'to', msg: 'The later date must come after the earlier one.' };
  }
  if (text.length > maxLen) return { part: 'from', msg: cap(what) + ' can be at most ' + maxLen + ' characters.' };
  return null;
}
